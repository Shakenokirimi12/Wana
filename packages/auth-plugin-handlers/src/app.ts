import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { Hono } from "hono";

import {
  getUserByEmail,
  getUserById,
  getWebAuthnCredentialByCredentialId,
  insertFirstWebAuthnCredential,
  insertWebAuthnCredential,
  inviteTokenAllowsWebAuthnRegistration,
  listWebAuthnCredentialIdsForUser,
  updateWebAuthnCredentialCounter,
} from "./db.js";
import type { AuthPluginEnv } from "./env.js";
import {
  isWebAuthnEmailEnrollmentEnabled,
  isOpenSignupEnabled,
  OPEN_SIGNUP_TOKEN,
} from "./env.js";
import {
  putWebAuthnChallenge,
  takeWebAuthnChallenge,
} from "./challenge-kv.js";
import { createDashboardSession, getSessionUserId } from "./session.js";
import {
  webauthnExpectedOrigins,
  webauthnExpectedRpIds,
  webauthnRpId,
  webauthnRpName,
} from "./webauthn-request.js";

function safeNext(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    raw.startsWith("/\\")
  ) {
    return "/";
  }
  return raw;
}

export function createAuthPluginApp(): Hono<{ Bindings: AuthPluginEnv }> {
  const app = new Hono<{ Bindings: AuthPluginEnv }>();

  app.post("/api/webauthn/login/options", async (c) => {
    let body: { email?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const email =
      typeof body.email === "string" ? body.email.trim() : "";
    const rpID = webauthnRpId(c.req.url, c.env);

    // Email-less / discoverable-credential flow. The browser shows every
    // passkey registered for this RP; we resolve the user from the chosen
    // credential at verify-time. No user lookup here means we also have no
    // enumeration oracle — a malformed request and a legit request take
    // the same code path.
    if (!email) {
      const options = await generateAuthenticationOptions({
        rpID,
        timeout: 60000,
        // Empty allow-list = "use any discoverable credential for this RP."
        allowCredentials: [],
        userVerification: "required",
      });
      const challengeKey = crypto.randomUUID();
      await putWebAuthnChallenge(c.env.SYSTEM_CONFIG, challengeKey, {
        kind: "authentication",
        challenge: options.challenge,
        // No userId — verify will pull it from the credential row.
      });
      return c.json({ optionsJSON: options, challengeKey });
    }

    // Legacy email-keyed flow. Kept for backwards compatibility (older
    // browsers without discoverable-credential support, or accounts whose
    // first passkey was registered before resident keys were on).
    const user = await getUserByEmail(c.env.DB_CONTROL, email);
    const credIds = user
      ? await listWebAuthnCredentialIdsForUser(c.env.DB_CONTROL, user.id)
      : [];
    if (!user || credIds.length === 0) {
      return c.json(
        {
          error: "login_unavailable",
          message:
            "サインインできませんでした。メールアドレスとパスキーをご確認ください。",
        },
        400
      );
    }
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: 60000,
      allowCredentials: credIds.map((id) => ({
        id,
        type: "public-key" as const,
      })),
      userVerification: "required",
    });
    const challengeKey = crypto.randomUUID();
    await putWebAuthnChallenge(c.env.SYSTEM_CONFIG, challengeKey, {
      kind: "authentication",
      challenge: options.challenge,
      userId: user.id,
    });
    return c.json({ optionsJSON: options, challengeKey });
  });

  app.post("/api/webauthn/login/verify", async (c) => {
    let body: {
      challengeKey?: string;
      credential?: AuthenticationResponseJSON;
      next?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const challengeKey = typeof body.challengeKey === "string" ? body.challengeKey : "";
    const credential = body.credential;
    if (!challengeKey || !credential) {
      return c.json({ error: "invalid_body" }, 400);
    }

    const stored = await takeWebAuthnChallenge(c.env.SYSTEM_CONFIG, challengeKey);
    if (!stored || stored.kind !== "authentication") {
      return c.json({ error: "invalid_challenge" }, 400);
    }

    const row = await getWebAuthnCredentialByCredentialId(
      c.env.DB_CONTROL,
      credential.id
    );
    if (!row) {
      return c.json({ error: "credential_mismatch" }, 401);
    }
    // Email-keyed flow: the server already picked which user we expect.
    // Discoverable flow: stored.userId is absent — accept whatever user the
    // credential row points at.
    if (stored.userId && row.userId !== stored.userId) {
      return c.json({ error: "credential_mismatch" }, 401);
    }

    const verification = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: stored.challenge,
      expectedOrigin: webauthnExpectedOrigins(c.req.url, c.env),
      expectedRPID: webauthnExpectedRpIds(c.req.url, c.env),
      credential: {
        id: row.credentialId,
        publicKey: isoBase64URL.toBuffer(row.publicKey, "base64url"),
        counter: row.counter,
      },
      requireUserVerification: true,
    });

    if (!verification.verified) {
      return c.json({ error: "verification_failed" }, 401);
    }

    await updateWebAuthnCredentialCounter(
      c.env.DB_CONTROL,
      verification.authenticationInfo.credentialID,
      verification.authenticationInfo.newCounter
    );

    await createDashboardSession(c, row.userId);
    return c.json({ ok: true, next: safeNext(body.next) });
  });

  app.post("/api/webauthn/register/options", async (c) => {
    let body: { email?: string; inviteToken?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const email = typeof body.email === "string" ? body.email : "";
    const inviteToken =
      typeof body.inviteToken === "string" ? body.inviteToken.trim() : "";

    const enrollment = isWebAuthnEmailEnrollmentEnabled(c.env);
    const openSignup =
      inviteToken === OPEN_SIGNUP_TOKEN && isOpenSignupEnabled(c.env);
    const inviteOk =
      inviteToken.length > 0 &&
      inviteToken !== OPEN_SIGNUP_TOKEN &&
      (await inviteTokenAllowsWebAuthnRegistration(
        c.env.DB_CONTROL,
        inviteToken,
        email
      ));
    const sessionUserId = await getSessionUserId(c);
    const baseAllow = enrollment || inviteOk || openSignup;
    if (!baseAllow && !sessionUserId) {
      return c.json({ error: "enrollment_disabled" }, 403);
    }

    // Resolve the target account. When the ONLY authorization is the active
    // session (authed-self), derive the target purely from `sessionUserId` and
    // never trust the body `email` to pick a different account — a logged-in
    // user can only add a passkey to their OWN account.
    let user: { id: string; email: string; name: string } | null;
    if (!baseAllow && sessionUserId) {
      user = await getUserById(c.env.DB_CONTROL, sessionUserId);
      if (user && email && email.trim().toLowerCase() !== user.email.toLowerCase()) {
        return c.json({ error: "email_mismatch" }, 400);
      }
    } else {
      user = await getUserByEmail(c.env.DB_CONTROL, email);
    }
    if (!user) {
      return c.json({ error: "unknown_email" }, 404);
    }

    const authedSelf = !!sessionUserId && sessionUserId === user.id;
    if (!baseAllow && !authedSelf) {
      return c.json({ error: "enrollment_disabled" }, 403);
    }

    const rpID = webauthnRpId(c.req.url, c.env);
    const existing = await listWebAuthnCredentialIdsForUser(
      c.env.DB_CONTROL,
      user.id
    );
    const firstPasskeyOnly = !authedSelf && (openSignup || inviteOk);
    if (firstPasskeyOnly && existing.length > 0) {
      return c.json({ error: "already_registered" }, 409);
    }

    const uidBuf = new TextEncoder().encode(user.id);
    const options = await generateRegistrationOptions({
      rpName: webauthnRpName(c.env),
      rpID,
      userID: uidBuf,
      userName: user.email,
      userDisplayName: user.name,
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
      excludeCredentials: existing.map((id) => ({
        id,
        type: "public-key" as const,
      })),
    });

    const challengeKey = crypto.randomUUID();
    await putWebAuthnChallenge(c.env.SYSTEM_CONFIG, challengeKey, {
      kind: "registration",
      challenge: options.challenge,
      userId: user.id,
      inviteToken: inviteToken || undefined,
      firstPasskeyOnly,
    });

    return c.json({ optionsJSON: options, challengeKey });
  });

  app.post("/api/webauthn/register/verify", async (c) => {
    let body: {
      email?: string;
      challengeKey?: string;
      credential?: RegistrationResponseJSON;
      next?: string;
      inviteToken?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const challengeKey = typeof body.challengeKey === "string" ? body.challengeKey : "";
    const credential = body.credential;
    const email = typeof body.email === "string" ? body.email : "";
    const inviteToken =
      typeof body.inviteToken === "string" ? body.inviteToken.trim() : "";
    if (!challengeKey || !credential || !email) {
      return c.json({ error: "invalid_body" }, 400);
    }

    const enrollment = isWebAuthnEmailEnrollmentEnabled(c.env);
    const openSignup =
      inviteToken === OPEN_SIGNUP_TOKEN && isOpenSignupEnabled(c.env);
    const inviteOk =
      inviteToken.length > 0 &&
      inviteToken !== OPEN_SIGNUP_TOKEN &&
      (await inviteTokenAllowsWebAuthnRegistration(
        c.env.DB_CONTROL,
        inviteToken,
        email
      ));
    const sessionUserId = await getSessionUserId(c);
    const baseAllow = enrollment || inviteOk || openSignup;
    if (!baseAllow && !sessionUserId) {
      return c.json({ error: "enrollment_disabled" }, 403);
    }

    // Mirror register/options: in the authed-self path the target is the
    // session user, never the body email.
    let user: { id: string; email: string; name: string } | null;
    if (!baseAllow && sessionUserId) {
      user = await getUserById(c.env.DB_CONTROL, sessionUserId);
      if (user && email.trim().toLowerCase() !== user.email.toLowerCase()) {
        return c.json({ error: "email_mismatch" }, 400);
      }
    } else {
      user = await getUserByEmail(c.env.DB_CONTROL, email);
    }
    if (!user) {
      return c.json({ error: "unknown_email" }, 404);
    }

    const authedSelf = !!sessionUserId && sessionUserId === user.id;
    if (!baseAllow && !authedSelf) {
      return c.json({ error: "enrollment_disabled" }, 403);
    }

    const stored = await takeWebAuthnChallenge(c.env.SYSTEM_CONFIG, challengeKey);
    if (
      !stored ||
      stored.kind !== "registration" ||
      stored.userId !== user.id ||
      (stored.inviteToken ?? "") !== inviteToken
    ) {
      return c.json({ error: "invalid_challenge" }, 400);
    }

    if (stored.firstPasskeyOnly || openSignup) {
      const existingCreds = await listWebAuthnCredentialIdsForUser(
        c.env.DB_CONTROL,
        user.id
      );
      if (existingCreds.length > 0) {
        return c.json({ error: "already_registered" }, 409);
      }
    }

    const verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: stored.challenge,
      expectedOrigin: webauthnExpectedOrigins(c.req.url, c.env),
      expectedRPID: webauthnExpectedRpIds(c.req.url, c.env),
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return c.json({ error: "verification_failed" }, 400);
    }

    const webauthnCred = verification.registrationInfo.credential;
    const publicKeyB64 = isoBase64URL.fromBuffer(webauthnCred.publicKey, "base64url");
    const transportsJson =
      webauthnCred.transports && webauthnCred.transports.length > 0
        ? JSON.stringify(webauthnCred.transports)
        : null;

    try {
      if (stored.firstPasskeyOnly || openSignup) {
        const inserted = await insertFirstWebAuthnCredential(c.env.DB_CONTROL, {
          userId: user.id,
          credentialId: webauthnCred.id,
          publicKeyBase64Url: publicKeyB64,
          counter: webauthnCred.counter,
          transportsJson,
        });
        if (!inserted) {
          return c.json({ error: "already_registered" }, 409);
        }
      } else {
        await insertWebAuthnCredential(c.env.DB_CONTROL, {
          userId: user.id,
          credentialId: webauthnCred.id,
          publicKeyBase64Url: publicKeyB64,
          counter: webauthnCred.counter,
          transportsJson,
        });
      }
    } catch {
      return c.json({ error: "credential_exists" }, 409);
    }

    await createDashboardSession(c, user.id);

    return c.json({ ok: true, next: safeNext(body.next) });
  });

  return app;
}
