import { SPACE_TYPE, spaceAddress } from "../space-address";

const ODP = "com.opendatingprotocol";
const COLLECTION = {
  profile: `${ODP}.profile`,
  listing: `${ODP}.listing`,
  chat: `${ODP}.chat`,
  message: `${ODP}.chatMessage`,
  intimate: `${ODP}.intimateProfile`,
};

function space(type: string, asks: [name: string, value: string][]): string {
  return `space:${type}?${asks.map(([name, value]) => `${name}=${value}`).join("&")}`;
}
const collections = (...names: string[]) =>
  names.map((name): [string, string] => ["collection", name]);

/** What the app asks of an account its owner signs in with: that person's own three Spaces, no more. */
export const ACCOUNT_PERMISSIONS = [
  "atproto",
  // the pictures and videos of the profile
  "blob?accept=image/*&accept=video/*",
  // the profile and this app's listing, and who may read them
  space(SPACE_TYPE, [
    ["skey", "profile"],
    ...collections(COLLECTION.profile, COLLECTION.listing),
    ["manage", "create"],
    ["manage", "update"],
  ]),
  // the member's own copy of their chats, which backup home may read it, and its end when they delete
  // everything
  space(`${ODP}.chatSpace`, [
    ["skey", "chats"],
    ...collections(COLLECTION.chat, COLLECTION.message),
    ["action", "read"],
    ["action", "create"],
    ["action", "update"],
    ["manage", "create"],
    ["manage", "update"],
    ["manage", "delete"],
  ]),
  // intimate tags: every change gets a Space with a new name, so these cannot be named one by one
  space(`${ODP}.intimateSpace`, [
    ...collections(COLLECTION.intimate),
    ["manage", "create"],
    ["manage", "delete"],
  ]),
] as const;

/** Only for a profile still linked from the shared Space of the first months: read it, end it. */
export function sharedSpacePermission(spaceUri: string): string {
  const { authority, skey } = spaceAddress(spaceUri);
  return space(SPACE_TYPE, [
    ["authority", authority],
    ["skey", skey],
    ...collections(COLLECTION.profile, COLLECTION.listing),
    ["action", "read"],
    ["action", "update"],
    ["action", "delete"],
  ]);
}

/**
 * The one list of permissions (issue #331). The served client document and the lab's client name all of
 * it; a sign-in asks for the shared Space (`sharedSpaceUri`) only when the member's profile is still there.
 */
export function accountScope(sharedSpaceUri?: string | null): string {
  return [
    ...ACCOUNT_PERMISSIONS,
    ...(sharedSpaceUri ? [sharedSpacePermission(sharedSpaceUri)] : []),
  ].join(" ");
}

/** The OAuth client document a home fetches to learn who is asking: this site, for one app. */
export function clientMetadata(origin: string, appName: string, spaceUri: string) {
  return {
    client_id: `${origin}/odp-client-metadata.json`,
    client_name: appName,
    client_uri: origin,
    redirect_uris: [`${origin}/open-dating`] as [string],
    scope: accountScope(spaceUri),
    grant_types: ["authorization_code", "refresh_token"] as ["authorization_code", "refresh_token"],
    response_types: ["code"] as ["code"],
    token_endpoint_auth_method: "none" as const,
    application_type: "web" as const,
    dpop_bound_access_tokens: true as const,
  };
}

/**
 * The same document for the closed lab on this computer. A client on a loopback address has no
 * document to fetch: it carries its return address and its permissions in its name.
 */
export function labClientMetadata(origin: string, appName: string, spaceUri: string) {
  const document = clientMetadata(origin, appName, spaceUri);
  const redirect = document.redirect_uris[0] as `http://127.0.0.1${string}`;
  const { client_uri: _served, ...rest } = document;
  return {
    ...rest,
    client_id: `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope: rest.scope })}`,
    redirect_uris: [redirect] as [typeof redirect],
    application_type: "native" as const,
  };
}
