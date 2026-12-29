const MAX_JSON_BYTES = 1024 * 1024;

import { labMode } from "../_shared/lab.ts";
export { labMode, plcDirectory } from "../_shared/lab.ts";

import { PRODUCTION_ORIGIN } from "../_shared/origins.ts";
import { pinnedRequest, type PinnedConnect } from "../odp-managed/pinned-get.ts";

export const ODP_BIND_ORIGIN = PRODUCTION_ORIGIN;

export function safeRemoteBase(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (labMode()) {
    // The lab home answers on an unprivileged published port (e.g. pds.<slug>.localhost:9443), so a
    // port is allowed here and only here; production below still accepts 443 alone.
    if (url.protocol !== "https:" || url.username || url.password ||
        url.search || url.hash || url.pathname !== "/" || /[^a-z0-9.-]/.test(host)) throw new Error("Unsafe AT host endpoint");
    return url;
  }
  if (url.protocol !== "https:" || url.port && url.port !== "443" || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/" ||
      !host.includes(".") || host === "localhost" ||
      /\.(localhost|local|internal|test|invalid|example)$/.test(host) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host.startsWith("[") ||
      /[^a-z0-9.-]/.test(host))
    throw new Error("Unsafe AT host endpoint");
  return url;
}

function publicIpv4(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a, b, c] = octets as [number, number, number, number];
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    // 192.0.0.0/24 (protocol assignments) and 192.0.2.0/24 (documentation) only: the rest of
    // 192.0.0.0/16 is ordinary public space (i0.wp.com is 192.0.77.2, Gravatar 192.0.80.x)
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
    return false;
  return true;
}

function ipv4Parts(text: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return null;
  return text.split(".").map(Number);
}

/** An IPv6 address as its eight 16-bit groups, or null when it is not one (a zone or brackets included). */
export function ipv6Groups(text: string): number[] | null {
  let value = text.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(value) || (value.match(/::/g) ?? []).length > 1) return null;
  // a dotted IPv4 tail (::ffff:10.0.0.1, 64:ff9b::192.168.0.1) is two groups
  const tail = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (tail) {
    const parts = ipv4Parts(tail[1]!);
    if (!parts || parts.some((n) => n > 255)) return null;
    const groups = `${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
    value = value.slice(0, value.length - tail[1]!.length) + groups;
  }
  if (value.includes(".")) return null;
  const [head, rest] = value.includes("::")
    ? (value.split("::") as [string, string])
    : [value, null];
  const read = (part: string) => (part ? part.split(":") : []);
  const front = read(head);
  const back = rest === null ? [] : read(rest);
  const missing = 8 - front.length - back.length;
  if (rest === null ? missing !== 0 : missing < 1) return null;
  const all = [...front, ...Array(rest === null ? 0 : missing).fill("0"), ...back];
  if (all.length !== 8 || all.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return all.map((group) => parseInt(group, 16));
}

const embeddedIpv4 = (high: number, low: number) => [high >> 8, high & 0xff, low >> 8, low & 0xff];

/**
 * Whether an address a host name resolves to is one Cherishly may connect to: a public unicast
 * address. IPv6 is allowed only in global unicast (2000::/3) and the well-known NAT64 prefix; an
 * address that carries an IPv4 address inside it (NAT64 64:ff9b::/96, 6to4 2002::/16) is judged by
 * that IPv4 address, so 64:ff9b::10.0.0.1 or 2002:0a00:0001:: is as private as 10.0.0.1. The
 * local-use NAT64 prefix (64:ff9b:1::/48), Teredo (2001::/32), documentation (2001:db8::/32) and
 * every IPv4-mapped or -compatible form are refused outright.
 */
export function publicIp(ip: string): boolean {
  const v4 = ipv4Parts(ip);
  if (v4) return publicIpv4(v4);
  const g = ipv6Groups(ip);
  if (!g) return false;
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0)
    return publicIpv4(embeddedIpv4(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return false;
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return false;
  if (g[0] === 0x2002) return publicIpv4(embeddedIpv4(g[1]!, g[2]!));
  return true;
}

export async function assertPublicDns(
  host: string,
  lookup: (name: string, type: "A" | "AAAA") => Promise<string[]> = dohLookup,
): Promise<void> {
  await publicAddress(host, lookup);
}

/**
 * The address to connect to for `host`, after every address it resolves to was found public: its
 * first IPv4 address, else its first IPv6 one. Throws when it resolves to nothing or to any
 * private address. In the closed lab nothing is checked and the answer is the name itself.
 */
export async function publicAddress(
  host: string,
  lookup: (name: string, type: "A" | "AAAA") => Promise<string[]> = dohLookup,
): Promise<string> {
  if (labMode()) return host;
  const [v4, v6] = await Promise.all([lookup(host, "A"), lookup(host, "AAAA")]);
  const addresses = [...v4, ...v6];
  if (!addresses.length || addresses.some((ip) => !publicIp(ip)))
    throw new Error("AT host resolves to a private address");
  return addresses[0]!;
}

export type CheckedNetwork = {
  lookup?: Parameters<typeof publicAddress>[1];
  connect?: PinnedConnect;
};

/** The address we check is the one we dial. Redirects are refused without opening another host. */
export async function requestCheckedAddress(
  url: URL,
  options: { headers?: HeadersInit; body?: string; timeoutMs: number },
  network: CheckedNetwork = {},
) {
  safeRemoteBase(url.origin);
  const address = await publicAddress(url.hostname, network.lookup);
  const response = await pinnedRequest(url, address, {
    ...options,
    ...(network.connect ? { connect: network.connect } : {}),
  });
  if (
    response.status < 200 ||
    response.status > 599 ||
    (response.status >= 300 && response.status < 400)
  ) {
    response.close();
    throw new Error("The AT host did not return a usable response");
  }
  return response;
}

/** PDS and identity JSON at an externally chosen host. */
export async function fetchCheckedJson(
  url: URL,
  options: { headers?: HeadersInit; body?: string } = {},
  network: CheckedNetwork = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("accept", "application/json");
  const response = await requestCheckedAddress(url, { ...options, headers, timeoutMs: 8000 }, network);
  try {
    const body = response.status === 204 || response.status === 205
      ? null
      : await response.body(MAX_JSON_BYTES);
    return new Response(body, { status: response.status, headers: response.headers });
  } finally {
    response.close();
  }
}

async function dohLookup(name: string, type: "A" | "AAAA"): Promise<string[]> {
  const q = new URLSearchParams({ name, type });
  const response = await fetch(`https://cloudflare-dns.com/dns-query?${q}`, {
    headers: { accept: "application/dns-json" }, redirect: "error", signal: AbortSignal.timeout(4000),
  });
  const body = await readJsonLimited<{ Answer?: { type: number; data: string }[] }>(response);
  return (body.Answer ?? []).filter((entry) => entry.type === (type === "A" ? 1 : 28)).map((entry) => entry.data);
}

export async function readJsonLimited<T>(response: Response): Promise<T> {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_JSON_BYTES) throw new Error("AT host response too large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("AT host returned no body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_JSON_BYTES) { await reader.cancel(); throw new Error("AT host response too large"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
