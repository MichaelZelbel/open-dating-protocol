import { appName } from "@/config/settings";
import { plainText } from "@/lib/plain";

/** Words a member never needs to read: an identity address, a status code, the protocol's own names. */
const TECHNICAL =
  /did:|\bDID\b|\bAT (?:account|Space)\b|\bHTTP\b|\bJSON\b|\bRPC\b|\(\d{3}\)|\bundefined\b|\bnull\b/;

/**
 * What to show a member for something that went wrong, in plain words. The app's own written
 * sentences (they start with a capital letter and end like a sentence) pass through as they are. A
 * lost connection gets the usual sentence for it; anything else a program said (the browser's
 * "Failed to fetch", a server's "Space request failed (500)", a thing that is not an error at all)
 * is replaced by `fallback`, which is written for the place where it is shown.
 */
export function memberMessage(cause: unknown, fallback: string): string {
  if (cause instanceof TypeError)
    return `${appName()} could not reach its server. Check your connection and try again.`;
  if (!(cause instanceof Error)) return fallback;
  // an error from a server carries its status: its text was written for programs
  if (typeof (cause as { status?: unknown }).status === "number") return fallback;
  const text = cause.message.trim();
  if (text.length < 8 || text.length > 240 || !/^[A-Z].*[.!?]$/s.test(text) || TECHNICAL.test(text))
    return fallback;
  return plainText(text);
}
