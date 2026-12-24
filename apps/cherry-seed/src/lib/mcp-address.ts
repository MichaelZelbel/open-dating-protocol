import { settings } from "@/config/settings";

/** Where this site lives: the preset's address, else wherever the page is served from ("" on the server). */
export function siteOrigin(): string {
  return settings().siteUrl || (typeof window === "undefined" ? "" : window.location.origin);
}

// The anonymous demo address: no key, an in-memory session acting for Sam of Sam & Alex.
export function mcpAddress(origin: string): string {
  return `${origin || siteOrigin()}/mcp`;
}

// A person's own assistant address. The key is shown once on Your account.
export function personalMcpAddress(origin: string, key: string): string {
  return `${origin || siteOrigin()}/mcp?key=${encodeURIComponent(key)}`;
}
