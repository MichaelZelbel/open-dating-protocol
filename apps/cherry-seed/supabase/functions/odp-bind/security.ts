const MAX_JSON_BYTES = 1024 * 1024;

import { labMode } from "../_shared/lab.ts";
export { labMode, plcDirectory } from "../_shared/lab.ts";

export function safeRemoteBase(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (labMode()) {
    // The lab home answers on an unprivileged published port (e.g. pds.<slug>.localhost:9443), so a
    // port is allowed here and only here; production above still accepts 443 alone.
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

function publicIp(ip: string): boolean {
  if (ip.includes(":")) {
    const value = ip.toLowerCase();
    return !/^(::|fc|fd|fe[89ab]|ff|2001:db8)/.test(value) && !value.includes("::ffff:");
  }
  const octets = ip.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 ||
      a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19) ||
      a === 192 && b === 0 || a === 192 && b === 0 && c === 2 ||
      a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113)
    return false;
  return true;
}

export async function assertPublicDns(
  host: string,
  lookup: (name: string, type: "A" | "AAAA") => Promise<string[]> = dohLookup,
): Promise<void> {
  if (labMode()) return;
  const addresses = (await Promise.all([lookup(host, "A"), lookup(host, "AAAA")])).flat();
  if (!addresses.length || addresses.some((ip) => !publicIp(ip))) throw new Error("AT host resolves to a private address");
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
  const text = new TextDecoder().decode(Uint8Array.from(chunks.flatMap((chunk) => Array.from(chunk))));
  return JSON.parse(text) as T;
}
