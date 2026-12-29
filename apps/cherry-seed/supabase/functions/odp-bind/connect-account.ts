// A member connects the dating account they already have (issue #331). The proof is a token the account
// itself signed for its own profile Space: only an app its owner has just allowed at the home can get
// one, and it lives for a minute. Which login it belongs to is never taken from the request.
import { parseSpaceToken, spaceHostAud, verifySpaceToken } from "@atproto/space";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Home, HomeConfig } from "../_shared/homes.ts";
import { ownerSpaceUri } from "../_shared/owner-spaces.ts";
import { appName } from "../_shared/settings.ts";

export type DidDocument = {
  id?: string;
  service?: { id: string; type?: string; serviceEndpoint: string }[];
  verificationMethod?: { id: string; type?: string; publicKeyMultibase?: string }[];
};

export const otherPerson = () =>
  `Another person on ${appName()} already uses this dating account. Choose a different account.`;
export const OTHER_ACCOUNT =
  "Your profile here is connected to a different dating account. Sign in with that one instead.";
const NOT_PROVEN = "Your account's home did not confirm this account. Try again.";

/** The end of the year 9999: a home may let a proof live longer than a date can say. */
const LAST_SECOND = 253_402_300_799;

const ACCOUNT = /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.%-]+(?::[a-zA-Z0-9._%-]+)*)$/;

/**
 * The app's own place at the home an account lives on: that home's when it is a known one, otherwise
 * the public home's, whose client document any home can read.
 */
export function appHome(config: HomeConfig, host: string): Home {
  return (
    config.homes.find((home) => home.pdsUrl === host) ??
    config.homes.find((home) => home.id === "open-dating") ??
    config.primary
  );
}

/** The homes a member can name as the place of their account, with this app's name on their sharing lists. */
export function accountHomes(config: HomeConfig) {
  return config.homes.map(({ id, name, pdsUrl, endpoints }) => ({
    id,
    name,
    url: pdsUrl,
    clientId: endpoints.clientId,
  }));
}

/** The account whose own key signed this token, or null when it proves nothing. */
export async function provenAccount(
  token: unknown,
  readDocument: (did: string) => Promise<DidDocument>,
): Promise<string | null> {
  if (typeof token !== "string" || !token || token.length > 8192) return null;
  let did: string;
  try {
    did = parseSpaceToken("delegation", token).payload.iss;
  } catch {
    return null;
  }
  if (!ACCOUNT.test(did)) return null;
  // Read first: a home or directory that does not answer is not a wrong proof.
  const document = await readDocument(did);
  const key = document.verificationMethod?.find(
    (item) => item.id === "#atproto" || item.id === `${did}#atproto`,
  )?.publicKeyMultibase;
  if (!key) return null;
  try {
    await verifySpaceToken("delegation", token, {
      getSigningKey: () => `did:key:${key}`,
      aud: spaceHostAud(did as Parameters<typeof spaceHostAud>[0]),
      sub: ownerSpaceUri(did),
    });
  } catch {
    return null;
  }
  return did;
}

/**
 * One login uses a proof: the database remembers whose it was for as long as it is good, and only a hash
 * of it. For the same login it stays good, so a call whose answer got lost can be sent again.
 *
 * It does not bind a proof to one app: the token names no app, so that needs a change of the protocol and
 * is not solved here.
 */
async function usedByThisLogin(
  admin: Pick<SupabaseClient, "rpc">,
  userId: string,
  did: string,
  token: string,
): Promise<boolean> {
  const { jti, exp } = parseSpaceToken("delegation", token).payload;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${jti} ${did}`));
  const { data, error } = await admin.rpc("use_account_proof", {
    p_user_id: userId,
    p_proof: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    ),
    p_expires_at: new Date(Math.min(exp, LAST_SECOND) * 1000).toISOString(),
  });
  if (error) throw error;
  return data === true;
}

/** What to answer when the database refuses a connection or a link, or null when it accepted. */
export function refusedConnection(outcome: unknown): { code: string; error: string } | null {
  if (outcome === "connected" || outcome === "linked") return null;
  if (outcome === "other_person") return { code: "other_person", error: otherPerson() };
  if (outcome === "other_account") return { code: "other_account", error: OTHER_ACCOUNT };
  throw new Error(`The account was not connected (${String(outcome)})`);
}

/** Connects the account the token proves to the signed-in member. Harmless to repeat. */
export async function connectAccount(
  admin: Pick<SupabaseClient, "rpc">,
  userId: string,
  token: unknown,
  config: HomeConfig,
  readDocument: (did: string) => Promise<DidDocument>,
  hostOf: (did: string) => Promise<string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const did = await provenAccount(token, readDocument);
  const notProven = { status: 403, body: { code: "not_proven", error: NOT_PROVEN } };
  if (!did) return notProven;
  const clientId = appHome(config, await hostOf(did)).endpoints.clientId;
  if (!(await usedByThisLogin(admin, userId, did, token as string))) return notProven;
  const { data, error } = await admin.rpc("connect_odp_account", { p_user_id: userId, p_did: did });
  if (error) throw error;
  const refused = refusedConnection(data);
  if (refused) return { status: 409, body: refused };
  return { status: 200, body: { ok: true, did, clientId } };
}
