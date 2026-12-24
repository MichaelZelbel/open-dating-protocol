// The member's own profile Space, as only this browser may change it (issue #331): the Space is made
// when the account has none, and this app is added to the list of apps that may show the profile.
// Whatever the member shares with other apps stays as it is.
import { CHERISHLY_CLIENT_URI, SpaceError, type DatingSpace, type SpaceTransport } from "./space";
import { matchesListingTarget, SPACE_TYPE } from "../space-address";
import { chatSpaceUri } from "../../../supabase/functions/_shared/chat-copies";

const MEMBERSPACE = "com.atproto.memberspace.policy";

type Policy = Record<string, unknown> & { $type?: unknown; allowedApps?: unknown };

/** The profile is closed, or open only to people its owner picked. An app must never open it up by itself. */
export class PrivateProfile extends Error {}

/** One call to the account's own home. */
export async function homeCall<T>(
  request: SpaceTransport,
  nsid: string,
  input: { query: Record<string, string> } | { body: unknown },
): Promise<T> {
  const response =
    "query" in input
      ? await request(`/xrpc/${nsid}?${new URLSearchParams(input.query)}`)
      : await request(`/xrpc/${nsid}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input.body),
        });
  const answer = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok)
    throw new SpaceError(
      response.status,
      answer.error ?? "",
      `${nsid} answered ${response.status}`,
    );
  return answer;
}

const spaceOf = (did: string) => `at:space/${did}/${SPACE_TYPE}/profile`;

/** Who may read the member's profile, or null when the account has no profile Space yet. */
export async function readSharing(request: SpaceTransport, did: string): Promise<Policy | null> {
  try {
    const { policy } = await homeCall<{ policy?: Policy }>(request, "com.atproto.space.getSpace", {
      query: { space: spaceOf(did) },
    });
    if (!policy) throw new Error("The home named no permissions for the profile");
    return policy;
  } catch (error) {
    if (error instanceof SpaceError && error.code === "SpaceNotFound") return null;
    throw error;
  }
}

const appsOf = (policy: Policy): string[] | null =>
  Array.isArray(policy.allowedApps)
    ? policy.allowedApps.filter((app): app is string => typeof app === "string")
    : null;

/** The same sharing with this app in it, or null when nothing has to change. */
export function sharedWith(policy: Policy | null, clientId: string): Policy | null {
  if (policy === null)
    return { $type: MEMBERSPACE, publicRead: true, publicWrite: false, allowedApps: [clientId] };
  if (policy.$type !== MEMBERSPACE || policy["publicRead"] !== true) throw new PrivateProfile();
  const apps = appsOf(policy);
  // no list means that every app may show it
  if (!apps || apps.includes(clientId)) return null;
  return { ...policy, allowedApps: [...apps, clientId] };
}

/** Lets this app show the profile. `before` is what readSharing found. */
export async function shareWithApp(
  request: SpaceTransport,
  did: string,
  before: Policy | null,
  clientId: string,
): Promise<void> {
  const policy = sharedWith(before, clientId);
  if (!policy) return;
  if (before)
    await homeCall(request, "com.atproto.space.updateSpace", {
      body: { space: spaceOf(did), policy },
    });
  else
    await homeCall(request, "com.atproto.space.createSpace", {
      body: { spaceType: SPACE_TYPE, skey: "profile", policy },
    });
}

type OwnConnection = { did: string; space: DatingSpace; request: SpaceTransport };

/** Takes this app's listing out of the member's own account. The profile stays theirs. */
export async function removeOurListing({ did, space }: OwnConnection): Promise<void> {
  const target = `${spaceOf(did)}/${did}/com.opendatingprotocol.profile/self`;
  for (const { rkey, value } of await space.listRecords(did, "com.opendatingprotocol.listing"))
    if (
      value["createdBy"] === CHERISHLY_CLIENT_URI &&
      matchesListingTarget(value["profile"], target)
    )
      await space.deleteListing(did, rkey);
}

/** Takes this app off the list of apps that may show the profile; the other apps keep their place. */
export async function stopSharing(
  { did, request }: OwnConnection,
  ourClientIds: string[],
): Promise<void> {
  const policy = await readSharing(request, did);
  const apps = policy && appsOf(policy);
  if (!apps) return;
  const others = apps.filter((app) => !ourClientIds.includes(app));
  if (others.length < apps.length)
    await homeCall(request, "com.atproto.space.updateSpace", {
      body: { space: spaceOf(did), policy: { ...policy, allowedApps: others } },
    });
}

const isMissing = (error: unknown) =>
  error instanceof SpaceError && ["SpaceNotFound", "RepoNotFound"].includes(error.code);

/**
 * Deletes the member's copy of their chats, and with it every message in it. Only when there is one: a
 * permission of before this right was asked for is refused by the home (403) before anything is changed.
 */
export async function deleteChats({ did, request }: OwnConnection): Promise<void> {
  const space = chatSpaceUri(did);
  try {
    await homeCall(request, "com.atproto.space.getSpace", { query: { space } });
    await homeCall(request, "com.atproto.space.deleteSpace", { body: { space } });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

/** The backup homes of this app no longer read the member's chats. */
export async function stopReadingChats(
  { did, request }: OwnConnection,
  readers: string[],
): Promise<void> {
  const space = chatSpaceUri(did);
  if (readers.length === 0) return;
  try {
    const { policy } = await homeCall<{ policy?: Policy }>(request, "com.atproto.space.getSpace", {
      query: { space },
    });
    const apps = policy && appsOf(policy);
    const others = apps?.filter((app) => !readers.includes(app));
    if (!apps || !others || others.length === apps.length) return;
    await homeCall(request, "com.atproto.space.updateSpace", {
      body: { space, policy: { ...policy, publicRead: others.length > 0, allowedApps: others } },
    });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

/** Deletes the profile and everything any app wrote about what the member looks for. */
export async function deleteProfile({ did, request }: OwnConnection): Promise<void> {
  const space = spaceOf(did);
  for (const collection of ["com.opendatingprotocol.listing", "com.opendatingprotocol.profile"])
    for (let page = 0; ; page++) {
      const { records } = await homeCall<{ records: { rkey: string }[] }>(
        request,
        "com.atproto.space.listRecords",
        { query: { space, repo: did, collection, limit: "100" } },
      ).catch((error: unknown) => {
        if (isMissing(error)) return { records: [] };
        throw error;
      });
      if (records.length === 0) break;
      if (page === 20) throw new Error("The home still has records of the profile");
      for (const { rkey } of records)
        await homeCall(request, "com.atproto.space.deleteRecord", {
          body: { space, repo: did, collection, rkey },
        });
    }
}

/** Ends the Spaces that held the member's intimate tags for this app. */
export async function endSpaces(request: SpaceTransport, spaces: string[]): Promise<void> {
  for (const space of spaces)
    await homeCall(request, "com.atproto.space.deleteSpace", { body: { space } }).catch(
      (error: unknown) => {
        if (!(error instanceof SpaceError && error.code === "SpaceNotFound")) throw error;
      },
    );
}
