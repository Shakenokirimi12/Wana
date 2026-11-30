const CONTROL_CHARS_RE = /[\r\n\0]/;
const EMAIL_ADDR_RE = /^[^\s@<>"'(),:;\\\[\]]+@[^\s@<>"'(),:;\\\[\]]+\.[^\s@<>"'(),:;\\\[\]]+$/;
const NON_ASCII_RE = /[^\x20-\x7E]/;

/**
 * Validate an email address passed into a MIME header (`To`, `From`, `Reply-To`).
 * Rejects CR/LF/NUL (header injection) and angle-bracket display-name smuggling.
 */
export function assertSafeEmailAddress(addr: string, field: string): string {
  const trimmed = addr.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed) || !EMAIL_ADDR_RE.test(trimmed)) {
    throw new Error(`Invalid email address for ${field}`);
  }
  return trimmed;
}

/**
 * Normalize a single-line MIME header value (like Subject) by rejecting or
 * stripping CR/LF/NUL before optional RFC-2047 UTF-8 Base64 encoding.
 */
export function encodeMimeSubject(subject: string): string {
  if (CONTROL_CHARS_RE.test(subject)) {
    throw new Error("Invalid control characters in email subject");
  }
  if (!NON_ASCII_RE.test(subject)) return subject;
  const utf8 = unescape(encodeURIComponent(subject));
  let b64 = "";
  for (let i = 0; i < utf8.length; i++) {
    b64 += String.fromCharCode(utf8.charCodeAt(i));
  }
  return `=?UTF-8?B?${btoa(b64)}?=`;
}

/**
 * Build an RFC-822 / MIME message for `cloudflare:email`, validating header
 * fields against CRLF / NUL header injection.
 */
export function buildRawMime(args: {
  from: string;
  fromName?: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
}): string {
  const from = assertSafeEmailAddress(args.from, "from");
  const to = assertSafeEmailAddress(args.to, "to");
  const replyTo = args.replyTo ? assertSafeEmailAddress(args.replyTo, "replyTo") : undefined;
  const fromHeader = args.fromName
    ? `${encodeMimeSubject(args.fromName.replace(/[\r\n\0"<>]/g, "").trim())} <${from}>`
    : from;

  const baseHeaders =
    `From: ${fromHeader}\r\n` +
    `To: ${to}\r\n` +
    `Subject: ${encodeMimeSubject(args.subject)}\r\n` +
    `MIME-Version: 1.0\r\n` +
    (replyTo ? `Reply-To: ${replyTo}\r\n` : "");

  if (args.text && args.html) {
    const boundary = `----=_wana_${crypto.randomUUID().replace(/-/g, "")}`;
    return (
      baseHeaders +
      `Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: text/plain; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: 8bit\r\n\r\n` +
      `${args.text}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: text/html; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: 8bit\r\n\r\n` +
      `${args.html}\r\n` +
      `--${boundary}--\r\n`
    );
  }
  const isHtml = !args.text && !!args.html;
  return (
    baseHeaders +
    `Content-Type: ${isHtml ? "text/html" : "text/plain"}; charset=UTF-8\r\n` +
    `Content-Transfer-Encoding: 8bit\r\n\r\n` +
    `${(isHtml ? args.html : args.text) ?? ""}\r\n`
  );
}
