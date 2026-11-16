# Cherishly and Open Dating Protocol

Cherishly is the first client of the ODP dating Space. The live Space is
`at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main`
at `https://pds.opendatingprotocol.com`. Its authority account is
`authority.pds.opendatingprotocol.com`; its policy is a private memberspace.
Profiles and listings belong to each writer's AT account and may live on another
Spaces-capable PDS. The ODP authority admits members; it does not write their
profiles. The current PDS runs the November 2026 Spaces alpha.

## Browser account and admission API

`https://accounts.opendatingprotocol.com/v1/config` returns `pdsUrl` and
`spaceUri`. Cherishly first checks a confirmed adult account. It sends that
account's Supabase access token as `Authorization: Bearer` to:

* `POST /v1/invites` with `{}`. The response is `{inviteCode,pdsUrl}`. The code
  is single-use and limited to five per account per day. The browser then calls
  `com.atproto.server.createAccount` on the PDS with handle, email, password,
  invite code and a **public** `recoveryKey` DID. The private recovery key stays
  with the user.
* After AT OAuth, `POST /v1/admit` with `{delegationToken}`. The authority
  verifies the PDS-signed delegation's DID, audience, Space and replay nonce,
  then grants read/write membership. It returns `{did,spaceUri}`.

The first admission adapter verifies Cherishly's confirmed email, age at least
18, adult confirmation and consent against its server-side account row. Other
clients need their own trusted eligibility adapter; an unverified browser age
flag is never sufficient. This does not make the profile format Cherishly-owned.

Cherishly OAuth requests the narrowly scoped permission
`space:com.opendatingprotocol.datingSpace?authority=did:plc:d3dxmnets3bsqzyrkuja6alw&skey=main`.
The profile key is `self`; each listing has a TID key. Listings may carry
`createdBy` with the creating client's origin so that client can recover its
own listing URI after a failed local bind. Clients preserve unknown optional
fields and other clients' listings.

## Partner projection

A registered client service can call `GET /v1/space/changes?after=0&limit=100`
with its server-only bearer token. The response has `events` (sequence, DID,
repo and Space revisions, removal flag), `cursor`, `spaceUri` and `refreshedAt`.
The authority checks the Space writer list at least every five minutes. A
client can call `POST /v1/space/credential` with
`{credentialKey:"did:key:..."}` using the same bearer token. The response
contains a ten-minute Space credential bound to that client's ephemeral P-256
key. The client uses it to read private member records and blobs from each
writer's own PDS. The bearer token and credentials stay on the client server,
never in its browser bundle.

The ODP service can also call a registered client webhook after its five-minute
scan. The first Cherishly webhook is configured only after its receiving Edge
function is live. External edits and deletes must purge client indexes;
deleting a source record cannot erase an already exported copy or screenshot.

## Testing and current limits

The isolated lab, with fictional accounts and a local PLC, is described in
[SPACES-ALPHA.md](SPACES-ALPHA.md). A two-host migration and private Space
export/import have not yet been proven. The live PDS has local daily backups,
but no verified off-host restore. AT Protocol's [beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warns that alpha data may not migrate smoothly to beta. Those limits prevent
an unconditional host-failure survival or universal deletion claim today.
