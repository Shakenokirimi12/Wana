import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import type { Env } from "@/types/bindings";

/**
 * One-time flash cookies for newly issued project API keys and webhook HMAC
 * secrets. Keeps plaintext secrets out of redirect URLs / query strings
 * (which otherwise leak into browser history, Referer headers, and server
 * access logs).
 */
const PROJ_KEY_COOKIE = "wana_proj_key_flash";
const WEBHOOK_SECRET_COOKIE = "wana_wh_secret_flash";
const FLASH_TTL_S = 60;
const KEY_RE = /^[A-Za-z0-9_-]{20,200}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{20,200}$/;

export function setProjectKeyFlash(
  c: Context<{ Bindings: Env }>,
  projectId: string,
  plainKey: string
): void {
  if (!projectId || !KEY_RE.test(plainKey)) return;
  const value = JSON.stringify({ projectId, key: plainKey });
  setCookie(c, PROJ_KEY_COOKIE, value, {
    path: "/p",
    httpOnly: true,
    sameSite: "Lax",
    secure: c.req.url.startsWith("https:"),
    maxAge: FLASH_TTL_S,
  });
}

/** Reads and clears the flash cookie when viewing `projectId` (non-matching project ignores without deleting). */
export function takeProjectKeyFlash(
  c: Context<{ Bindings: Env }>,
  projectId: string
): string | null {
  const raw = getCookie(c, PROJ_KEY_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { projectId?: unknown; key?: unknown };
    if (
      parsed.projectId === projectId &&
      typeof parsed.key === "string" &&
      KEY_RE.test(parsed.key)
    ) {
      deleteCookie(c, PROJ_KEY_COOKIE, {
        path: "/p",
        secure: c.req.url.startsWith("https:"),
      });
      return parsed.key;
    }
  } catch {
    deleteCookie(c, PROJ_KEY_COOKIE, {
      path: "/p",
      secure: c.req.url.startsWith("https:"),
    });
  }
  return null;
}

export function setWebhookSecretFlash(
  c: Context<{ Bindings: Env }>,
  projectId: string,
  endpointId: string,
  plainSecret: string
): void {
  if (!projectId || !endpointId || !SECRET_RE.test(plainSecret)) return;
  const value = JSON.stringify({
    projectId,
    endpointId,
    secret: plainSecret,
  });
  setCookie(c, WEBHOOK_SECRET_COOKIE, value, {
    path: "/p",
    httpOnly: true,
    sameSite: "Lax",
    secure: c.req.url.startsWith("https:"),
    maxAge: FLASH_TTL_S,
  });
}

export function takeWebhookSecretFlash(
  c: Context<{ Bindings: Env }>,
  projectId: string
): { endpointId: string; secret: string } | null {
  const raw = getCookie(c, WEBHOOK_SECRET_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      projectId?: unknown;
      endpointId?: unknown;
      secret?: unknown;
    };
    if (
      parsed.projectId === projectId &&
      typeof parsed.endpointId === "string" &&
      parsed.endpointId.length > 0 &&
      typeof parsed.secret === "string" &&
      SECRET_RE.test(parsed.secret)
    ) {
      deleteCookie(c, WEBHOOK_SECRET_COOKIE, {
        path: "/p",
        secure: c.req.url.startsWith("https:"),
      });
      return { endpointId: parsed.endpointId, secret: parsed.secret };
    }
  } catch {
    deleteCookie(c, WEBHOOK_SECRET_COOKIE, {
      path: "/p",
      secure: c.req.url.startsWith("https:"),
    });
  }
  return null;
}
