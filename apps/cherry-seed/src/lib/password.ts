// The password rule (0.5.5): at least 12 characters and at most 72 (what the sign-in server's hash
// takes), no rules about kinds of characters (NIST SP 800-63B advises against them), and never a
// password that is known from a data breach. The length is also the sign-in server's own rule
// (scripts/db.mjs, password_min_length), so it cannot be skipped through the API; the breach check
// runs in the browser, because Cherishly's sign-in server cannot run it on its plan.

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 72;

export const PASSWORD_HINT = `At least ${PASSWORD_MIN} characters. A few words in a row work well.`;

/** Characters as a person counts them (an emoji is one), which is what the hint promises. */
const length = (pw: string) => Array.from(pw).length;

/** The length rule's sentence, or null when the length is fine. */
export function passwordLengthProblem(pw: string): string | null {
  if (length(pw) < PASSWORD_MIN) return `The password needs at least ${PASSWORD_MIN} characters.`;
  // the server's hash reads at most 72 bytes, so the limit counts bytes, as it does
  if (new TextEncoder().encode(pw).length > PASSWORD_MAX)
    return `Keep the password to at most ${PASSWORD_MAX} characters.`;
  return null;
}

export const BREACHED =
  "This password is in a list of passwords leaked in data breaches, so it is easy to guess. Choose another one.";

/** "empty" before anything is typed, "short" while the rule is not met, "ok" once it is. */
export type PasswordLevel = "empty" | "short" | "ok";

export function passwordLevel(pw: string, breached = false): PasswordLevel {
  if (!pw) return "empty";
  return passwordLengthProblem(pw) || breached ? "short" : "ok";
}

/** What the line under the bar says. */
export function passwordStatus(pw: string, breached = false): string {
  if (!pw) return "";
  if (breached) return "Found in a data breach. Choose another one.";
  const n = length(pw);
  if (n < PASSWORD_MIN) {
    const left = PASSWORD_MIN - n;
    return left === 1 ? "1 more character." : `${left} more characters.`;
  }
  if (new TextEncoder().encode(pw).length > PASSWORD_MAX) return "That is too long.";
  return "Good.";
}

async function sha1Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/**
 * Whether the password is in Have I Been Pwned's list of leaked passwords. Only the first five
 * characters of its SHA-1 hash leave the browser, and only to Cherishly's own server
 * (/password-check/<prefix>), which asks the list with padding; the rest of the hash is compared
 * here. Fails open: when the list cannot be reached, the password counts as not found.
 */
export async function passwordBreached(
  pw: string,
  get: (url: string) => Promise<Response> = (url) =>
    fetch(url, { signal: AbortSignal.timeout(5000) }),
): Promise<boolean> {
  if (!pw) return false;
  try {
    const hash = await sha1Hex(pw);
    const r = await get(`/password-check/${hash.slice(0, 5)}`);
    if (!r.ok) return false;
    const rest = hash.slice(5);
    for (const line of (await r.text()).split("\n")) {
      const [suffix, count] = line.trim().split(":");
      // padding lines carry a count of 0
      if (suffix?.toUpperCase() === rest && Number(count) > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}
