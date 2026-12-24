// The way back from the page of an account's home (issue #331). The home returns the person to
// /open-dating with a one-time code in the address. It is taken out of the address before anything
// else on the page reads or changes it (db() in lib/cherishly/client.ts asks first), and used once.

export const ACCOUNT_PAGE = "/open-dating";
/**
 * Somebody is bringing a dating account they already have: they are on its page, or on the sign-in
 * or welcome page that leads to it (`next`).
 */
export function bringingAccount(pathname: string, search: unknown): boolean {
  const next = (search as { next?: unknown } | null)?.next;
  return pathname.replace(/\/$/, "") === ACCOUNT_PAGE || next === ACCOUNT_PAGE;
}

/** Noted while the person is at their home's page, so a closed window can be told from a new visit. */
export const LEAVING_KEY = "cherishly-account-leaving";
const LEAVING_MS = 60 * 60_000;
const PARTS = ["state", "code", "error", "error_description", "error_uri", "iss", "response"];

let held: URLSearchParams | null = null;

/** Takes the home's answer out of the address and keeps it for the page. Harmless anywhere else. */
export function holdAccountReturn(): void {
  if (window.location.pathname.replace(/\/$/, "") !== ACCOUNT_PAGE) return;
  const url = new URL(window.location.href);
  const inHash = new URLSearchParams(url.hash.slice(1));
  const answer = [inHash, url.searchParams].find(
    (params) => params.has("state") && (params.has("code") || params.has("error")),
  );
  if (!answer) return;
  held = new URLSearchParams(answer);
  if (answer === inHash) url.hash = "";
  else for (const part of PARTS) url.searchParams.delete(part);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

/** The home's answer, once. */
export function takeAccountReturn(): URLSearchParams | null {
  const answer = held;
  held = null;
  return answer;
}

export function noteLeaving(userId: string): void {
  try {
    window.localStorage.setItem(LEAVING_KEY, JSON.stringify({ user: userId, at: Date.now() }));
  } catch {
    // storage blocked: a closed window then simply starts over
  }
}

export function clearLeaving(): void {
  try {
    window.localStorage.removeItem(LEAVING_KEY);
  } catch {
    // nothing was kept
  }
}

/** True once when this person left for their home within the hour and came back without an answer. */
export function cameBackEmptyHanded(userId: string): boolean {
  try {
    const raw = window.localStorage.getItem(LEAVING_KEY);
    if (!raw) return false;
    clearLeaving();
    const note = JSON.parse(raw) as { user?: unknown; at?: unknown };
    return note.user === userId && typeof note.at === "number" && Date.now() - note.at < LEAVING_MS;
  } catch {
    return false;
  }
}
