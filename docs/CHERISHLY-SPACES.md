# How a dating app connects to a home

This is the contract for every dating app, not only for Cherishly. Cherishly is the first
client, so it is the example here. To try your app, run a home of your own
([complete home guide](../deploy/self-host/FULL-HOME.md)) or start the sample app with a
local home (`bash deploy/cherry-seed/up.sh --with-home`). To connect an app to the first
public home, ask at support@opendatingprotocol.com. Its operator decides which apps it trusts.

The live Space of that first home is
`at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main`
at `https://pds.opendatingprotocol.com`. Its authority account is
`authority.pds.opendatingprotocol.com`; its policy is a private memberspace.
Profiles and listings belong to each writer's AT account and may live on another
Spaces-capable PDS. The ODP authority admits members; it does not write their
profiles. The PDS runs the AT Protocol Spaces public beta (since 1 December 2026), so
every Space and record address here is in the beta form `at:space/{authorityDid}/{type}/{skey}`
(a record adds `/{authorDid}/{collection}/{rkey}`). It is a beta with no announced date for leaving
it, and a Space's data is protected by access control, not end-to-end encryption.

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
* To leave with their data, the owner first calls
  `com.atproto.space.clearRecords` on their own PDS with
  `{space,repo:<their DID>}`. This clears every collection in that Space repo,
  including other clients' listings. Verify empty profile/listing lists and
  inaccessible old media CIDs. Then an admitted person calls
  `POST /v1/withdraw` with a fresh
  `{delegationToken}` from their AT account. The authority removes their
  membership and marks the admission withdrawn. The endpoint checks the
  caller's entire Space repo, without a collection filter, and refuses to
  revoke while any record remains; it checks again after removal and restores
  membership if a record appeared during that step. This action is independent of
  Cherishly; deleting a Cherishly account does not remove the person's ODP
  membership or profile. Rejoining requires a new adult
  eligibility check.

Membership and suspension are keyed by the person's AT DID. Each trusted
client account receives a separate verified grant to that DID. A person may
connect the same DID through another dating client or through a newly created
Cherishly account; neither client can replace a different account's DID grant.
Withdrawal removes membership for the DID across clients, and a suspended DID
cannot bypass its block by using a new client account.

The first admission adapter verifies Cherishly's confirmed email, age at least
18, adult confirmation and consent against its server-side account row. Other
clients register a trusted server-side eligibility adapter, identified with the
`X-ODP-Client` request header. For the HTTPS endpoint, the authority sends a `POST`
without a body and follows no redirect. The authority supports a Supabase adult adapter
or an HTTPS adult verification endpoint. The latter receives the signed-in
user's bearer token plus a private partner key and returns
`{subject,age,emailConfirmed,adultConfirmed,consent}`. The authority requires
status 200, an integer age of at least 18 and all three booleans true. `subject` must
never change for the same person and never pass to another person. Its operator stores partner
settings in a mode-600 `partners.json`, copied to its private data directory
by the installer. The browser cannot vouch for its own age. This admission
policy does not make the profile format Cherishly-owned.

An app asks a member's account only for that person's own Spaces. The sample app requests
these permissions (`ACCOUNT_PERMISSIONS` in
[client-metadata.ts](../apps/cherry-seed/src/lib/open-dating/client-metadata.ts)), next to
`atproto` and `blob?accept=image/*&accept=video/*`:

```text
space:com.opendatingprotocol.datingSpace?skey=profile&collection=com.opendatingprotocol.profile&collection=com.opendatingprotocol.listing&manage=create&manage=update
space:com.opendatingprotocol.chatSpace?skey=chats&collection=com.opendatingprotocol.chat&collection=com.opendatingprotocol.chatMessage&action=read&action=create&action=update&manage=create&manage=update&manage=delete
space:com.opendatingprotocol.intimateSpace?collection=com.opendatingprotocol.intimateProfile&manage=create&manage=delete
```

Ask for the second only if your app keeps chats, and for the third only if it has intimate
tags.

The calls above that take a `delegationToken` prove who the member is. Get the token from the
member's own PDS with `GET /xrpc/com.atproto.space.getDelegationToken?space={spaceUri}`,
where `spaceUri` is the one from `/v1/config`; every token works once. With an OAuth login
this needs one more permission, for the first home
`space:com.opendatingprotocol.datingSpace?authority=did:plc:d3dxmnets3bsqzyrkuja6alw&skey=main&action=read`.
A profile from the first months may still be stored in that shared Space; to edit or delete
it there, add the two profile collections, `action=update` and `action=delete`.

The profile key is `self`; each listing has a TID key. Listings may carry
`createdBy` with the creating client's origin so that client can recover its
own listing URI after a failed local bind. Clients preserve unknown optional
fields and other clients' listings.

The pinned PDS does not resolve third-party Lexicons for write validation (observed on
the alpha; the beta lab seeds with `validate:false` the same way); its built-in schema
list is compiled into the image. Cherishly validates ODP
records against the published Lexicons before writing and after reading, then
sends `validate:false` to this PDS for the custom record. This does not require
another independent host to install an ODP-specific PDS image.

## Owner Spaces and app sharing

The owner-held profile and listing live at
`at:space/{ownerDid}/com.opendatingprotocol.datingSpace/profile`. The Space starts
with the originating app as its only allowed app. The owner can keep that setting, enable
selected apps, or opt into all connected apps. Only approved, registered clients appear
in the available-app list. `GET /v1/config` advertises the home's default `homeAppId`;
clients other than that default send their registered ID in `X-ODP-Client`.

- `GET /v1/apps` returns `{apps:[{id,name,clientId}]}`.
- `GET /v1/apps/{id}/client-metadata.json` publishes the public attestation key at
  the app's OAuth client ID. The app signs an attestation for each Space credential
  request with its own private key. Its app identity is separate from the user's login.
- `POST /v1/profile-directory` accepts a signed-in, verified adult member's bearer token
  and `X-ODP-Client`. Its body is `{delegationToken, mode, appIds}`. A one-time
  delegation token for the existing shared enrollment Space proves the owner's AT DID
  and must match the signed-in account's active admission. Mode is `home-only`,
  `selected`, or `all`. The legacy `cherishly-only` value is accepted for Cherishly.
  Pass the app IDs already applied to the native policy in `appIds` for `selected`
  and `all`. Send an empty list to share with just the originating app. The response
  returns the effective opted-in peer app IDs and owner Space URI. The authenticated
  originating app is omitted from the directory audience. If another app originates
  a profile and the owner selects Cherishly, Cherishly receives the directory link.
- `GET /v1/profile-directory?after=0&limit=100` uses the partner's server-only feed
  bearer. It returns `{clientId,cursor,events}`. Active events contain `seq`,
  `profileId`, `did`, `spaceUri` and `removed:false`. Removal events contain
  `seq`, the opaque `profileId` and `removed:true`. Even a client replaying the
  feed from the beginning cannot recover a revoked profile's directory link. `seq` only
  ever rises, also after a home was restored from a backup, and gaps mean nothing. It can
  be larger than 32 bits: keep it as a 64-bit integer. The same holds for `/v1/space/changes`.

Publish a link after the matching native Space policy succeeds. The directory carries
links only and grants no read permission. It omits profiles shared with just their originating app. Apps use their
signed identity at the owner's PDS to request a read credential. All mode resolves the
current registry to a native allowlist. Adding a partner does not immediately give it
directory links or profile access. On the next owner session the managing client
reconciles the native policy first, then the directory, using the saved all-app choice.
Removing an app stops it from obtaining new credentials. Already issued credentials
can remain valid until expiry, and an app may still hold a copy from an earlier read.

## Private intimate tags

Each consenting adult writes their own intimate tags to a Space on their own PDS.
`com.opendatingprotocol.intimateProfile` uses the record key `self`. Its `tags` and
`tagLabels` arrays carry the same tags in the same order, with a human-readable
label for each ID. A partner in a household uses their own AT account for the
intimate record. The ordinary profile and its directory entry carry no intimate
tags, audience settings, or links to these private Spaces.

The app stores each revision at a fresh
`at:space/{personDid}/com.opendatingprotocol.intimateSpace/intimate-{32-lowercase-hex}`.
For `nobody`, use an owner-only `com.atproto.personalspace.policy`. A shared
revision uses `com.atproto.managedspace.policy` with `managingApp` set to the
`intimateManagingApp` value from `/v1/config`. In production this is
`did:web:accounts.opendatingprotocol.com#odp-intimate` and the accounts service
publishes its DID document at `/.well-known/did.json`.

A registered dating app can request a private pointer on behalf of a signed-in
reader through `POST /v1/intimate-space`. Send the app's server-only partner
feed bearer and `{ownerDid,delegationToken}`. Use the individual's DID for
`ownerDid`. If the ordinary profile is a household, use the household DID
and add the person's published `memberKey` to the body. The one-use token is
issued by the reader's PDS for the shared enrollment Space in `/v1/config`.
The result is `{spaceUri}` if the exact two people are eligible through that
app, or `{spaceUri:null}` otherwise. Never share this pointer in a public
profile, directory, or feed. The result carries no tag values.

To read a shared record, ask the owner's PDS for a Space credential through
`com.atproto.space.authorizeSpaceSync`. Supply the reader's separate, fresh
PDS delegation for the returned intimate Space and the approved app's client
attestation. The PDS verifies them and calls the managing service at
`GET /xrpc/com.atproto.managedspace.checkAccess` with `space`, `repo` (the
reader DID), and `clientId`. The manager verifies the owner PDS's Service Auth
signature, owner, audience, method, time window and one-use nonce. It resolves
the app through the approved registry and checks the live revision, consent
and match in Cherishly. It returns the read decision and always denies writes.
The individual's owner access is enforced directly by their PDS.

For connected apps, both individuals must allow the app and have an active,
verified Cherishly match. Cherishly also supports a local reciprocal audience.
Blocking, withdrawal, ineligible accounts and private revisions deny new
credentials. A match made solely on another app is currently outside the
authorization service. An app's claim that two people matched is insufficient
to grant access.

The pinned PDS grants credentials lasting up to ten minutes (measured on the alpha, not
yet re-measured on the beta). They remain
usable until expiry unless individually revoked. A reader's old credential
only covers its original Space URI. When changing tags or their audience, write
a fresh revision and remove the old source record before completing the edit.
Never write newly hidden data to a previously shared URI. A credential issued
before a block or unmatch can still read an unchanged old record until expiry.
In every case the app may already hold a copy from a previous read.

## Partner projection for the legacy shared Space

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

A home may also carry ten operator-owned demonstration members, so that a client
has permissioned data to develop against before real people join. They are
`did:web` identities named `demo-01` to `demo-10` under the PDS hostname, and
they appear in `/v1/space/changes` and `listWriters` like any other member.
Their profiles and listings carry `"example": true`. **A client must not present
such a record as a real person, must not offer to message, like, match or report
it, and must not count it in any figure it shows a user.** Treat the flag, not
the handle, as the test: a future home may use other names. A client that wants
nothing to do with them can drop every record carrying the flag. The field is
absent on every ordinary record and must never be inferred from a display name.

The ODP service can also call a registered client webhook after its five-minute
scan. The first Cherishly webhook is configured only after its receiving Edge
function is live. External edits and deletes must purge client indexes;
deleting a source record cannot erase an already exported copy or screenshot.

For safety, an ODP operator can run the root-only `member-policy.mjs suspend
<DID> <reason>` command on the authority host. It removes the member from the
Space and blocks readmission. `allow-readmission` changes the block to a
withdrawn state; the person still has to pass a trusted client eligibility
check before membership is granted again. No public operator-suspend endpoint
exists. Revocation blocks new Space credentials. On the alpha, a
credential issued before removal remains readable until its ten-minute expiry;
the isolated lab confirmed this. Another authorized member with a still-valid
credential could fetch a known record URI even after the writer disappeared
from `listWriters`. Client indexes must purge on the removal event, and the
owner must delete records before withdrawing to remove source data. Do not
promise instantaneous erasure from all readers.

The alpha still let an owner write a new Space record with full PDS
bearer auth after their membership has been removed. A client must not present
withdrawal as a permanent server-side write ban. Rejoining the shared dating
Space still requires the trusted adult admission flow.

The isolated lab verified the full order: `clearRecords` left no profile or
listing, old image and MP4 CIDs returned `BlobNotFound`, and an owner-signed
withdrawal removed membership. A direct withdrawal with another client's
record still present returned HTTP 409; after clearing all collections, it
returned HTTP 200. It does not erase cached data already exported by another
client.

## Testing and current limits

The isolated lab, with fictional accounts and a local PLC, is described in
[SPACES.md](SPACES.md). On 3 December 2026 the proofs ran on the Spaces public beta, on the beta PDS image
`ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93` (PDS 0.4.6000):
`bash demo/migration-run.sh` (same-DID migration with the private Space imported whole, image and video, between two beta homes,
using the account's independent recovery key, plus a move from a home on the Spaces alpha image to a beta home with
`tools/account-migration --source-alpha`, which cannot import the alpha's archives and writes the records one by one) and
`bash demo/standby-run.sh` (the standby copy and takeover) each passed twice in a row. Details and what the beta changed
are in [ACCOUNT-MIGRATION.md](ACCOUNT-MIGRATION.md) and [STANDBY-HOME.md](STANDBY-HOME.md). An alpha home cannot be upgraded
in place: the beta image does not start healthy on an alpha data directory. Each live home makes
a daily local backup and sends an encrypted copy of it to another server. Such a copy was fetched, decrypted and checked;
starting a whole home from one on a new server has not been tried. AT Protocol's [beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warned that alpha data may not migrate smoothly to the beta, so the live homes are moved with the
account migration tool, not upgraded in place. Those limits prevent
an unconditional host-failure survival or universal deletion claim today.
