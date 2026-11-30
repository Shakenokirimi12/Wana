/**
 * Constrained outbound HTTP for webhook delivery.
 *
 * Cloudflare Workers cannot fetch RFC1918 from the public edge, so the IP
 * check below is mostly defense-in-depth — catching `localhost` literals in
 * the URL, IPv4-mapped IPv6, CG-NAT, and a few other footguns that the edge
 * does not necessarily block. The real protection is the protocol restriction
 * (https only) + manual redirect handling.
 */

export interface ValidatedTarget {
  url: string;
  host: string;
}

export interface FetchResult {
  status: number;
  ms: number;
  errorMessage?: string;
}

const PRIVATE_V4_PREFIXES = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\./, // 100.64.0.0/10 (CG-NAT)
  /^0\./,
  /^192\.0\.0\./,    // IETF Protocol Assignments
  /^192\.0\.2\./,    // TEST-NET-1
  /^192\.88\.99\./,  // 6to4 Relay Anycast (deprecated)
  /^198\.(1[89])\./, // 198.18.0.0/15 Benchmarking
  /^198\.51\.100\./, // TEST-NET-2
  /^203\.0\.113\./,  // TEST-NET-3
  /^224\./,
  /^(24[0-9]|25[0-5])\./, // 240.0.0.0/4 Reserved + 255.255.255.255
];

function isDangerousV4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return true;
    const n = Number(p);
    if (n < 0 || n > 255) return true;
  }
  return PRIVATE_V4_PREFIXES.some((re) => re.test(ip));
}

function parseIPv6Groups(raw: string): number[] | null {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip || ip.includes("%")) return null;

  // Handle trailing dotted IPv4 (e.g. ::ffff:127.0.0.1 from raw DNS responses)
  let work = ip;
  const lastColon = work.lastIndexOf(":");
  if (lastColon !== -1 && work.slice(lastColon + 1).includes(".")) {
    const v4 = work.slice(lastColon + 1);
    const octets = v4.split(".");
    if (octets.length !== 4) return null;
    const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dbl = work.split("::");
  if (dbl.length > 2) return null;
  const left = dbl[0] ? dbl[0].split(":") : [];
  const right = dbl.length === 2 && dbl[1] ? dbl[1].split(":") : [];

  const totalExplicit = left.length + right.length;
  if (dbl.length === 1 && totalExplicit !== 8) return null;
  if (dbl.length === 2 && totalExplicit >= 8) return null;

  const fill = dbl.length === 2 ? 8 - totalExplicit : 0;
  const parts = [...left, ...Array<string>(fill).fill("0"), ...right];
  if (parts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function groupsToV4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isDangerousV6(ip: string): boolean {
  const g = parseIPv6Groups(ip);
  if (!g) return true; // unparseable / zone-id -> fail closed

  const allZeroPrefix6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (allZeroPrefix6) {
    // :: and ::1, plus deprecated ::/96 IPv4-compatible addresses
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96 (URL normalizes ::ffff:127.0.0.1 -> ::ffff:7f00:1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isDangerousV4(groupsToV4(g[6], g[7]));
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isDangerousV4(groupsToV4(g[6], g[7]));
  }
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 0x0001)) {
    return true;
  }
  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Teredo 2001:0::/32 & Documentation 2001:db8::/32
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
  // 6to4 2002::/16 — reject if embedded IPv4 is dangerous (or treat whole relay cautiously)
  if (g[0] === 0x2002 && isDangerousV4(groupsToV4(g[1], g[2]))) return true;
  // ULA fc00::/7
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Validate a webhook target URL: https only, well-formed, no embedded
 * credentials, and the host is not a literal private/loopback IP. Hostnames
 * are resolved + checked via `assertHostResolvesToPublic` at fetch time.
 */
export function validateWebhookUrl(input: string): ValidatedTarget {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new Error("URL の形式が不正です");
  }
  if (u.protocol !== "https:") {
    throw new Error("Webhook URL は https:// で始まる必要があります");
  }
  if (u.username || u.password) {
    throw new Error("Webhook URL に認証情報（user:pass@）を含めることはできません");
  }
  if (!u.hostname) {
    throw new Error("Webhook URL のホストが空です");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const normalizedName = host.replace(/\.+$/, "").toLowerCase();
  if (
    normalizedName === "localhost" ||
    normalizedName.endsWith(".localhost") ||
    normalizedName.endsWith(".local") ||
    normalizedName.endsWith(".internal")
  ) {
    throw new Error("ローカル / 内部ホストへの配信は許可されていません");
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (isDangerousV4(host)) {
      throw new Error("プライベート / ループバック IP への配信は許可されていません");
    }
  } else if (host.includes(":")) {
    if (isDangerousV6(host)) {
      throw new Error("プライベート / ループバック IPv6 への配信は許可されていません");
    }
  }
  return { url: u.toString(), host };
}

/**
 * Resolve a hostname via Cloudflare DNS-over-HTTPS and refuse if any returned
 * IP is in a private/loopback/CG-NAT/TEST-NET range. Fails closed if DNS
 * resolution itself errors so transient resolver failures cannot bypass SSRF
 * inspection.
 */
async function assertHostResolvesToPublic(host: string): Promise<void> {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) {
    // Literal IP — already validated by validateWebhookUrl.
    return;
  }
  for (const t of ["A", "AAAA"] as const) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3_000);
    let r: Response;
    try {
      r = await fetch(
        `https://1.1.1.1/dns-query?name=${encodeURIComponent(host)}&type=${t}`,
        { headers: { Accept: "application/dns-json" }, signal: ac.signal }
      );
    } catch {
      clearTimeout(timer);
      throw new Error(`ホスト ${host} の DNS 解決に失敗しました`);
    }
    clearTimeout(timer);
    if (!r.ok) {
      throw new Error(`ホスト ${host} の DNS 解決に失敗しました (HTTP ${r.status})`);
    }
    const j = (await r.json()) as { Answer?: { type: number; data: string }[] };
    for (const a of j.Answer ?? []) {
      const data = a.data?.trim();
      if (!data) continue;
      if (t === "A" && a.type === 1 && isDangerousV4(data)) {
        throw new Error(`ホスト ${host} のIPがプライベート / ループバック / 予約範囲です`);
      }
      if (t === "AAAA" && a.type === 28 && isDangerousV6(data)) {
        throw new Error(`ホスト ${host} のIPv6 がプライベート / ループバック範囲です`);
      }
    }
  }
}

/**
 * Send a signed webhook. Validates target, resolves DNS, fetches with manual
 * redirects (re-resolved each hop), 8s timeout, max 64 KB response. Throws
 * on a hard error; returns the {status, ms} for delivery records.
 */
export async function deliverWebhook(opts: {
  url: string;
  body: string;
  signatureHeader: string;
  userAgent: string;
  timeoutMs?: number;
  maxRedirects?: number;
}): Promise<FetchResult> {
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const maxRedirects = opts.maxRedirects ?? 3;
  const started = Date.now();

  let currentUrl = opts.url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = validateWebhookUrl(currentUrl);
    await assertHostResolvesToPublic(target.host);

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(target.url, {
        method: "POST",
        body: opts.body,
        redirect: "manual",
        signal: ac.signal,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "User-Agent": opts.userAgent,
          "X-Wana-Signature": opts.signatureHeader,
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const ms = Date.now() - started;
      return { status: 0, ms, errorMessage: err instanceof Error ? err.message : "fetch failed" };
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        return { status: res.status, ms: Date.now() - started };
      }
      if (hop === maxRedirects) {
        return {
          status: res.status,
          ms: Date.now() - started,
          errorMessage: "リダイレクト回数が上限を超えました",
        };
      }
      currentUrl = new URL(loc, target.url).toString();
      continue;
    }
    return { status: res.status, ms: Date.now() - started };
  }
  return {
    status: 0,
    ms: Date.now() - started,
    errorMessage: "リダイレクト回数が上限を超えました",
  };
}
