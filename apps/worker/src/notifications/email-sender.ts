/**
 * Send a transactional email via Cloudflare Email Sending. The worker's
 * `SEND_MAIL` binding is configured in wrangler.jsonc with `send_email`. If
 * the binding or `MAIL_FROM` is missing, returns `{ ok: false }` instead of
 * throwing so the caller can record a graceful "rejected" delivery.
 */

import { EmailMessage } from "cloudflare:email";
import { buildRawMime } from "../lib/email-mime";

interface EmailEnv {
  SEND_MAIL?: { send(message: EmailMessage): Promise<void> };
  MAIL_FROM?: string;
}

export async function sendNotificationEmail(
  env: EmailEnv,
  opts: { to: string; subject: string; text: string }
): Promise<{ ok: boolean; error?: string }> {
  if (!env.SEND_MAIL || !env.MAIL_FROM) {
    return { ok: false, error: "email_not_configured" };
  }
  try {
    const cleanSubject = opts.subject.replace(/[\r\n\0]+/g, " ");
    const raw = buildRawMime({
      from: env.MAIL_FROM,
      fromName: "Wana",
      to: opts.to,
      subject: cleanSubject,
      text: opts.text,
    });
    const message = new EmailMessage(env.MAIL_FROM, opts.to.trim(), raw);
    await env.SEND_MAIL.send(message);
    return { ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: message };
  }
}
