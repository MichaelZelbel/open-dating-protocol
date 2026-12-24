// The date of birth a new account gives (0.5.5), instead of "Your age (18 or older)": a label that
// names the limit teaches a younger person which number to type, so the question is neutral (the
// FTC's guidance on age screens) and the answer is checked afterwards. Under 18 is refused with one
// plain sentence, and this browser does not show the form again for a day. The database checks
// the date again (private.birth_date_problem) and keeps it, so the age on a profile follows
// birthdays.
import { appName } from "@/config/settings";

export const ADULTS_ONLY = () => `Sorry, ${appName()} is only for adults.`;

export type BirthDate =
  { ok: true; iso: string; age: number } | { ok: false; problem: string; minor?: true };

/** Full years from the birth date to the given day (the day itself counts as the birthday). */
export function ageOn(year: number, month: number, day: number, today: Date): number {
  const m = today.getMonth() + 1;
  const d = today.getDate();
  return today.getFullYear() - year - (m < month || (m === month && d < day) ? 1 : 0);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The date typed in the three fields, checked: a real day, not in the future, at most 120 years. */
export function readBirthDate(
  day: string,
  month: string,
  year: string,
  today: Date = new Date(),
): BirthDate {
  const [d, m, y] = [day, month, year].map((s) => s.trim());
  if (!d || !m || !y) return { ok: false, problem: "Enter your date of birth." };
  const check = { ok: false as const, problem: "Check your date of birth." };
  if (!/^\d{1,2}$/.test(d) || !/^\d{1,2}$/.test(m) || !/^\d{4}$/.test(y)) return check;
  const [dn, mn, yn] = [Number(d), Number(m), Number(y)];
  // a day that exists: 31 April or 29 February 2001 turn into another date in Date.UTC
  const at = new Date(Date.UTC(yn, mn - 1, dn));
  if (at.getUTCFullYear() !== yn || at.getUTCMonth() !== mn - 1 || at.getUTCDate() !== dn)
    return check;
  const age = ageOn(yn, mn, dn, today);
  // below 0 is a day still to come
  if (age < 0 || age > 120) return check;
  if (age < 18) return { ok: false, problem: ADULTS_ONLY(), minor: true };
  return { ok: true, iso: `${yn}-${pad(mn)}-${pad(dn)}`, age };
}

// This browser answered with a date under 18: for a day the sign-up form is not shown again, so the
// back button or a reload does not invite another try with another year.
export const ADULTS_ONLY_KEY = "cherishly-adults-only";
const REMEMBER_MS = 24 * 60 * 60_000;

export function rememberMinor(now = Date.now()): void {
  try {
    window.localStorage.setItem(ADULTS_ONLY_KEY, JSON.stringify({ until: now + REMEMBER_MS }));
  } catch {
    // storage blocked: the refusal on screen is all there is
  }
}

export function minorRemembered(now = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(ADULTS_ONLY_KEY);
    if (!raw) return false;
    const until = (JSON.parse(raw) as { until?: unknown }).until;
    if (typeof until === "number" && until > now) return true;
    window.localStorage.removeItem(ADULTS_ONLY_KEY);
    return false;
  } catch {
    return false;
  }
}
