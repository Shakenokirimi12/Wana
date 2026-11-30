import { describe, it, expect } from "vitest";
import { buildRawMime, assertSafeEmailAddress, encodeMimeSubject } from "../email-mime";

describe("email-mime header injection protection", () => {
  it("builds valid multipart and single-part MIME messages", () => {
    const raw = buildRawMime({
      from: "noreply@example.com",
      fromName: "Wana",
      to: "user@example.com",
      subject: "Alert: Crash detected",
      text: "hello",
      html: "<p>hello</p>",
      replyTo: "support@example.com",
    });
    expect(raw).toContain("From: Wana <noreply@example.com>\r\n");
    expect(raw).toContain("To: user@example.com\r\n");
    expect(raw).toContain("Reply-To: support@example.com\r\n");
    expect(raw).toContain("Subject: Alert: Crash detected\r\n");
  });

  it("encodes non-ASCII subjects as RFC-2047", () => {
    const enc = encodeMimeSubject("障害通知: TypeError");
    expect(enc).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
  });

  it("rejects CR/LF/NUL header injection in to, from, replyTo, and subject", () => {
    expect(() =>
      buildRawMime({
        from: "noreply@example.com",
        to: "user@example.com\r\nBcc: evil@attacker.com",
        subject: "hi",
        text: "body",
      })
    ).toThrow();

    expect(() =>
      buildRawMime({
        from: "noreply@example.com",
        to: "user@example.com",
        replyTo: "a@b.com\nBcc: evil@attacker.com",
        subject: "hi",
        text: "body",
      })
    ).toThrow();

    expect(() =>
      buildRawMime({
        from: "noreply@example.com",
        to: "user@example.com",
        subject: "hi\r\nBcc: evil@attacker.com",
        text: "body",
      })
    ).toThrow();

    expect(() => assertSafeEmailAddress("evil@example.com\0", "to")).toThrow();
    expect(() => assertSafeEmailAddress("Attacker <evil@example.com>", "to")).toThrow();
  });
});
