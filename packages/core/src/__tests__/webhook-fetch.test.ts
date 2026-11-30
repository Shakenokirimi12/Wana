import { describe, it, expect, vi, afterEach } from "vitest";
import { validateWebhookUrl, deliverWebhook } from "../webhook-fetch";

describe("webhook-fetch SSRF validation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows valid https public URLs", () => {
    const res = validateWebhookUrl("https://hooks.example.com/wana");
    expect(res.host).toBe("hooks.example.com");
  });

  it("rejects non-https schemes and embedded credentials", () => {
    expect(() => validateWebhookUrl("http://hooks.example.com/a")).toThrow();
    expect(() => validateWebhookUrl("https://user:pass@hooks.example.com/a")).toThrow();
    expect(() => validateWebhookUrl("https://user@hooks.example.com/a")).toThrow();
  });

  it("rejects localhost, subdomains, trailing dots, and internal TLDs", () => {
    expect(() => validateWebhookUrl("https://localhost/hook")).toThrow();
    expect(() => validateWebhookUrl("https://localhost./hook")).toThrow();
    expect(() => validateWebhookUrl("https://sub.localhost/hook")).toThrow();
    expect(() => validateWebhookUrl("https://service.internal/hook")).toThrow();
    expect(() => validateWebhookUrl("https://printer.local/hook")).toThrow();
  });

  it("rejects IPv4 private / loopback / metadata / benchmarking literals", () => {
    expect(() => validateWebhookUrl("https://127.0.0.1/")).toThrow();
    expect(() => validateWebhookUrl("https://10.0.0.1/")).toThrow();
    expect(() => validateWebhookUrl("https://169.254.169.254/")).toThrow();
    expect(() => validateWebhookUrl("https://172.16.0.1/")).toThrow();
    expect(() => validateWebhookUrl("https://192.168.1.1/")).toThrow();
    expect(() => validateWebhookUrl("https://100.64.0.1/")).toThrow();
    expect(() => validateWebhookUrl("https://198.18.0.1/")).toThrow();
  });

  it("rejects IPv6 loopback, ULA, link-local, multicast, NAT64, Teredo, and IPv4-mapped hex forms", () => {
    expect(() => validateWebhookUrl("https://[::1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[::]/")).toThrow();
    expect(() => validateWebhookUrl("https://[fc00::1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[fd12:3456::1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[fe80::1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[ff02::1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[64:ff9b::10.0.0.1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[2001:0::1]/")).toThrow();
    // Critical: URL parser normalizes ::ffff:127.0.0.1 -> [::ffff:7f00:1]
    expect(() => validateWebhookUrl("https://[::ffff:127.0.0.1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[::ffff:169.254.169.254]/")).toThrow();
    expect(() => validateWebhookUrl("https://[::ffff:10.0.0.1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[::ffff:0:127.0.0.1]/")).toThrow();
    expect(() => validateWebhookUrl("https://[2002:7f00:0001::]/")).toThrow();
  });

  it("allows public IPv6 literals and public IPv4-mapped IPv6 literals", () => {
    expect(validateWebhookUrl("https://[2606:4700:4700::1111]/").host).toBe("2606:4700:4700::1111");
    expect(validateWebhookUrl("https://[::ffff:8.8.8.8]/").host).toBe("::ffff:808:808");
  });

  it("fails closed when DoH returns non-OK or resolves to a private IP", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Service Unavailable", { status: 503 })
    );
    await expect(
      deliverWebhook({
        url: "https://hooks.example.com/cb",
        body: "{}",
        signatureHeader: "t=1,v1=abc",
        userAgent: "wana-test",
      })
    ).rejects.toThrow(/DNS 解決に失敗/);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ Answer: [{ type: 1, data: "127.0.0.1" }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    await expect(
      deliverWebhook({
        url: "https://rebind.example.com/cb",
        body: "{}",
        signatureHeader: "t=1,v1=abc",
        userAgent: "wana-test",
      })
    ).rejects.toThrow(/プライベート/);
  });
});
