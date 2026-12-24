// The caller's network address as the hosting edge reports it, used only to limit how many demo
// sessions one caller starts. Only `cf-connecting-ip` counts: Cloudflare sets it itself, while
// headers such as `x-real-ip` are neither set nor stripped there and a client could rotate them.

/** The limit key for this request, or undefined when the edge named no address (then no limit). */
export function clientOf(request: Request): string | undefined {
  return addressKey(request.headers.get("cf-connecting-ip") ?? "");
}

/** The limit key for a raw address (an IPv6 one as its /64), or undefined when there is none. */
export function addressKey(address: string): string | undefined {
  const raw = address.trim().toLowerCase();
  if (!raw) return undefined;
  if (!raw.includes(":")) return raw;
  return ipv6Prefix64(raw) ?? raw;
}

/**
 * Anthropic's published outbound IPv4 ranges: every claude.ai user's connector calls come from
 * these shared addresses. Source: https://platform.claude.com/docs/en/api/ip-addresses (checked
 * 14 Dec 2026; no IPv6 outbound range is listed).
 */
export const ANTHROPIC_OUTBOUND_RANGES: readonly string[] = ["160.79.104.0/21", "153.61.208.0/20"];

function ipv4Number(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

/** Whether an IPv4 address lies in one of the ranges (CIDR, e.g. "160.79.104.0/21"). */
export function inIpv4Ranges(address: string, ranges: readonly string[]): boolean {
  const ip = ipv4Number(address.trim());
  if (ip === null) return false;
  return ranges.some((range) => {
    const [base, bits] = range.split("/");
    const start = ipv4Number(base ?? "");
    const size = 2 ** (32 - Number(bits));
    return start !== null && ip >= start && ip < start + size;
  });
}

/** The first 64 bits of an IPv6 address, so one network's many addresses count as one caller. */
function ipv6Prefix64(address: string): string | null {
  let a = address.split("%")[0] ?? "";
  if (a.includes(".")) return null;
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  } else groups = head;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  a = groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":");
  return `${a}::/64`;
}
