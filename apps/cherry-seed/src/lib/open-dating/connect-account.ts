// "Use the dating account you already have" (issue #331): the way to the page of the account's home and
// back. The person signs in and allows this app there; no password is ever typed or sent here. Every
// refusal ends in one sentence (ConnectError) and hands the permission back.
import { OAuthResponseError, type OAuthSession } from "@atproto/oauth-client-browser";
import { appName } from "@/config/settings";
import { db } from "@/lib/cherishly/client";
import { plainText } from "@/lib/plain";
import { clearLeaving, noteLeaving } from "./account-return";
import { homeCall, PrivateProfile, readSharing, sharedWith, shareWithApp } from "./account-space";
import { configuredHome, forgetOpenAccount, oauthClient, returnAddress } from "./auth";
import { accountScope } from "./client-metadata";
import { tellAccountChanged } from "./own-account";
import { SpaceError } from "./space";

/** A home the app knows by name, with the name this app has on the sharing lists there. */
export type AccountHome = { id: string; name: string; url: string; clientId: string };

/** Its message is the sentence the member reads. `connected`: the account is theirs, only showing it failed. */
export class ConnectError extends Error {
  constructor(
    message: string,
    public connected = false,
  ) {
    super(message);
  }
}

export const SENTENCES = {
  cancelled: () => `You did not allow ${appName()} at your account's home, so nothing was changed.`,
  unfinished: () =>
    "Your account's home did not finish the sign-in, so nothing was changed. Try again.",
  emptyHanded: () =>
    "You did not finish at your account's home, so nothing was changed. Try again when you are ready.",
  notSetUp: () => `${appName()} cannot open that home yet.`,
  away: () => "The home of your account does not answer right now. Try again in a few minutes.",
  unknownAddress: () =>
    "No dating account home answers at that address. Check the spelling, or try again in a few minutes.",
  noProfiles: () => "That home cannot keep a dating profile. Choose another home.",
  someoneElse: () =>
    `You are signed in to ${appName()} as someone else now, so nothing was changed. Try again.`,
  privateProfile: () =>
    `Your profile is private in the app you made it with, so ${appName()} cannot show it. Change that there, then try again.`,
  notShared: () =>
    `Your account is connected, but its home did not let ${appName()} show your profile yet. Try again.`,
  failed: () =>
    `${appName()} could not connect your account just now, so nothing was changed. Try again.`,
};

export async function accountHomes(): Promise<AccountHome[]> {
  const { data, error } = await db().functions.invoke("odp-bind", {
    body: { operation: "accountHomes" },
  });
  if (error || !data?.ok || !Array.isArray(data.homes)) throw new Error("The homes are unknown");
  return (data.homes as Partial<AccountHome>[]).filter(
    (home): home is AccountHome =>
      typeof home.id === "string" &&
      typeof home.name === "string" &&
      typeof home.clientId === "string" &&
      typeof home.url === "string" &&
      home.url.startsWith("https://"),
  );
}

/**
 * What to look up for the words typed under "Somewhere else": an account's handle or its permanent
 * id, or a home's address. The browser does the looking up; the app's server never sees the words.
 */
export function placesToTry(typed: string): string[] {
  const text = typed.trim().replace(/^@/, "");
  if (/^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+)$/.test(text)) return [text];
  const name = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i;
  if (name.test(text)) return [text.toLowerCase(), `https://${text.toLowerCase()}`];
  try {
    const url = new URL(text);
    if (url.protocol === "https:" && !url.username && !url.port && name.test(url.hostname))
      return [url.origin];
  } catch {
    // not an address either
  }
  return [];
}

type Destination = { known: string } | { typed: string };

/**
 * Leaves for the home's own page. `known` is a home from the list or the member's own account, `typed`
 * is what they wrote. The old shared Space is asked for only while their profile is still in it.
 */
export async function goToHome(to: Destination, userId: string): Promise<void> {
  const places = "known" in to ? [to.known] : placesToTry(to.typed);
  // A home picked from the list is asked at its own address; the app's own home setting is only for
  // looking up a typed handle. An app that has neither cannot start (the home is not to blame).
  const handle = "typed" in to && places.some((place) => !place.startsWith("https://") && !place.startsWith("did:"));
  if (handle && !configuredHome()) throw new ConnectError(SENTENCES.notSetUp());
  const picked = "known" in to && to.known.startsWith("https://") ? to.known : undefined;
  const client = await oauthClient(picked).catch((error: unknown) => {
    console.warn("This app cannot start a sign-in at a home", error);
    throw new ConnectError(SENTENCES.notSetUp());
  });
  const { data: link, error: unread } = await db().rpc("my_odp_link");
  if (unread) throw new ConnectError(SENTENCES.failed());
  const scope = link && !link.space_uri ? client.clientMetadata.scope : accountScope();
  for (const place of places) {
    try {
      const url = await client.authorize(place, { state: userId, ...(scope ? { scope } : {}) });
      noteLeaving(userId);
      window.location.assign(url.href);
      return;
    } catch (error) {
      console.warn("Could not reach an account's home", error);
      if (error instanceof OAuthResponseError && "typed" in to)
        throw new ConnectError(SENTENCES.noProfiles());
    }
  }
  throw new ConnectError("known" in to ? SENTENCES.away() : SENTENCES.unknownAddress());
}

const isAway = (error: unknown) =>
  !(error instanceof SpaceError) || error.status === 429 || error.status >= 500;

/** What the home must answer before anything is connected; a home without dating Spaces fails here. */
async function askHome(session: OAuthSession) {
  const request = session.fetchHandler.bind(session);
  const did = session.did;
  try {
    const { token } = await homeCall<{ token?: string }>(
      request,
      "com.atproto.space.getDelegationToken",
      { query: { space: `at:space/${did}/com.opendatingprotocol.datingSpace/profile` } },
    );
    const sharing = await readSharing(request, did);
    sharedWith(sharing, "");
    return { token, sharing, request };
  } catch (error) {
    if (error instanceof PrivateProfile) throw new ConnectError(SENTENCES.privateProfile());
    console.warn("The account's home did not answer as expected", error);
    const unsupported =
      error instanceof SpaceError &&
      (error.status === 404 || error.status === 501 || error.code === "MethodNotImplemented");
    throw new ConnectError(
      unsupported
        ? SENTENCES.noProfiles()
        : isAway(error)
          ? SENTENCES.away()
          : SENTENCES.unfinished(),
    );
  }
}

/** Shows the server the proof this account signed. The server alone decides whether it may be used. */
async function connectOnServer(did: string, delegationToken: string | undefined) {
  const { data, error } = await db().functions.invoke("odp-bind", {
    body: { operation: "connectAccount", delegationToken },
  });
  if (error?.context instanceof Response) {
    const reply = (await error.context.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof reply?.["code"] === "string" && typeof reply["error"] === "string")
      throw new ConnectError(plainText(reply["error"]));
  }
  if (error || !data?.ok || data.did !== did || typeof data.clientId !== "string")
    throw new ConnectError(SENTENCES.failed());
  return data as { did: string; clientId: string };
}

/**
 * The person is back from the home's page. Connects the account they just allowed, and no other, to
 * the login that left for it, and lets this app show the profile kept there.
 */
export async function finishReturn(answer: URLSearchParams, userId: string): Promise<string> {
  clearLeaving();
  let session: OAuthSession;
  let leftAs: string | null;
  try {
    const client = await oauthClient();
    const result = await client.initCallback(answer, returnAddress());
    session = result.session;
    leftAs = result.state;
  } catch (error) {
    if (answer.get("error") === "access_denied") throw new ConnectError(SENTENCES.cancelled());
    console.warn("The account's home did not finish the sign-in", error);
    throw new ConnectError(SENTENCES.unfinished());
  }
  let connected: { did: string; clientId: string } | null = null;
  try {
    if (leftAs !== userId) throw new ConnectError(SENTENCES.someoneElse());
    const { token, sharing, request } = await askHome(session);
    connected = await connectOnServer(session.did, token);
    forgetOpenAccount();
    await shareWithApp(request, session.did, sharing, connected.clientId);
  } catch (error) {
    if (!connected) await session.signOut().catch(() => undefined);
    if (error instanceof ConnectError) throw error;
    console.warn("The account could not be connected", error);
    throw connected
      ? new ConnectError(SENTENCES.notShared(), true)
      : new ConnectError(SENTENCES.failed());
  } finally {
    tellAccountChanged();
  }
  return session.did;
}
