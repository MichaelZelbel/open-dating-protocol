import { signOut } from "@/lib/cherishly/api";
import { db } from "@/lib/cherishly/client";
import { plainText } from "@/lib/plain";

const SIGN_IN_AGAIN = "For your safety, please sign in again to download your keys.";

/**
 * The server hands out the recovery file only to a sign-in from the last ten minutes (odp-managed,
 * operation "export"), so a session that has been open longer is asked to sign in again first.
 */
export class SignInAgainFirst extends Error {
  constructor(message = SIGN_IN_AGAIN) {
    super(message);
    this.name = "SignInAgainFirst";
  }
}

/** Give the member the credentials for using their portable identity outside Cherishly. */
export async function downloadManagedRecovery(): Promise<void> {
  const { data, error } = await db().functions.invoke("odp-managed", {
    body: { operation: "export" },
  });
  if (error?.context instanceof Response) {
    const reply = (await error.context.json().catch(() => null)) as {
      code?: unknown;
      error?: unknown;
    } | null;
    if (reply?.code === "recent_sign_in") throw new SignInAgainFirst();
    // three a day: the server says so in plain words
    if (reply?.code === "export_limit" && typeof reply.error === "string")
      throw new Error(plainText(reply.error));
  }
  if (error || !data?.did || !data?.recoveryKey || !data?.password)
    throw new Error("Your account recovery file could not be prepared. Try again.");
  const blob = new Blob(
    [JSON.stringify({ type: "Cherishly portable account recovery", ...data }, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "cherishly-portable-account.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Signs out on this device and opens the sign-in page for a fresh sign-in, which brings the member
 * back to this page. The server counts only a sign-in a stolen session cannot make by itself (an
 * emailed code or link, a provider, Continue with Telegram), so the page offers those and no
 * password, and says why. Every one of them follows that `next`.
 */
export async function signInAgain(
  go: (href: string) => void = (href) => window.location.assign(href),
): Promise<void> {
  const here = `${window.location.pathname}${window.location.search}`;
  await signOut();
  go(`/signin?next=${encodeURIComponent(here)}&fresh=keys`);
}
