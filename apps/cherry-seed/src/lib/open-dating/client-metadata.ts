const SPACE_TYPE = "com.opendatingprotocol.datingSpace";

/** The OAuth client document a home fetches to learn who is asking: this site, for one app. */
export function clientMetadata(origin: string, appName: string, spaceUri: string) {
  const [, , authority, , , skey] = spaceUri.split("/");
  return {
    client_id: `${origin}/odp-client-metadata.json`,
    client_name: appName,
    client_uri: origin,
    redirect_uris: [`${origin}/open-dating`],
    scope: `atproto blob:*/* space:${SPACE_TYPE}?authority=${authority}&skey=${skey}`,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "web",
    dpop_bound_access_tokens: true,
  };
}
