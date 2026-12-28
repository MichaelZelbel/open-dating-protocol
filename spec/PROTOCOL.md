# Open Dating Protocol: draft 0.5

Open Dating Protocol defines records that a dating app can read from an adult's AT Protocol account. Cherishly is the first client, but the record types are not Cherishly's database. The Lexicons in `lexicons/com/opendatingprotocol/` are published under the ODP authority DID. The protocol runs on the AT Protocol Spaces public beta (since 1 December 2026), and every Space and Space-record address in this document is in the beta form `at:space/...`. The Spaces PDS used here cannot dynamically validate third-party schemas on write; clients validate locally and the PDS accepts their custom records with `validate:false`. Spaces is a beta with no announced date for leaving it, and a Space's data is protected by access control on the hosts that serve it, not by end-to-end encryption.

## What is portable

In a dating Space, an account writes one `com.opendatingprotocol.profile` record at the key `self`. It describes one adult, a couple, or a group. The same account may write several `com.opendatingprotocol.listing` records in that Space, each expressing a different way to meet people. A listing points to that account's profile record in the same Space. This matches Cherishly's account plus its multiple visible profiles.

The published Space type is `com.opendatingprotocol.datingSpace` in [`../lexicons/com/opendatingprotocol/datingSpace.json`](../lexicons/com/opendatingprotocol/datingSpace.json). A Space record URI includes the authority, Space type and key, author, collection, and record key. It is not the public-repository form `at://authorDid/collection/key`. For example, a profile URI has this shape:

```text
at:space/{authorityDid}/com.opendatingprotocol.datingSpace/{spaceKey}/{authorDid}/com.opendatingprotocol.profile/self
```

The account that owns a profile is also the authority for that profile's Space. Use
`at:space/{authorDid}/com.opendatingprotocol.datingSpace/profile` as the Space URI and
`self` as the profile record key. Current users can keep their existing AT DID and member
keys. The legacy shared Space remains an enrollment and demo surface through migration.

Use a `com.atproto.memberspace.policy` with `publicWrite: false` and an explicit nonempty
`allowedApps` list of approved OAuth client IDs. With a nonempty list, `publicRead: true`
allows approved apps to obtain a Space credential without logging in as a member. The Space
authority verifies the app's signed client attestation and denies unauthorized apps and
requests without attestation. A writer must never enable public reads with an omitted or
empty app list. Reuse one Space and one profile when owners add or remove apps.

An app that passes the Space's reader policy can read the fields inside it. The people
who see data in the app are a different audience. When restricting people, only share
the fields those people may see. A directory entry must never include those fields.

Two apps can reuse a profile when both are authorized to read that Space. Writing the same
fields into two unrelated Spaces does not create automatic synchronization. This Space type
follows the current [Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)
and is published as a public Lexicon record.

The account DID and record URI identify the owner and record. The hosting PDS and dating app do not become the owner. A couple or group may be represented by one account, as Cherishly does today. A person's `did` inside `people` is optional. It is a link to an identity, not proof of consent, ownership, or verification. The account holder can edit or delete the group record. A represented person without control of that account cannot independently delete it through AT Protocol. Clients must not claim otherwise, and must provide a way to report or challenge an unwanted representation.

Chats are portable too, in a separate Space of their own: see "Chats" below. Likes, matches that have no chat, blocks that have no chat, and reports still stay with the app that holds them.

These records are for permissioned Spaces. Do not write them to a public AT Protocol repository or firehose. Exact location, date of birth, identity documents, age-check details, and contact details are outside this draft. Private messages belong only in the chat records below. `age` is optional and must be kept current by the writer; `0` or an unknown age is omitted. An operator tests the Spaces beta's handling of blobs, sharing, revocation, and migration on its own setup before members use it, and again before adopting a new beta release.

## How Cherishly maps today

| Cherishly field | Portable record | Treatment |
| --- | --- | --- |
| `Household.id` | Profile record URI | Do not expose or depend on a Cherishly database ID. |
| `kind`, `display_name`, `about`, `home_base` | Profile `kind`, `displayName`, `about`, `homeBase` | Keep the user's text. A broad home area is permitted; precise location is not part of the profile. |
| `people[]`: name, age, genders, pronouns, orientation, boundaries, interests | Profile `people[]` | Each person has an optional stable `memberKey`; an optional DID may link their own account. Cherishly string arrays become `{ "value": "..." }` terms. |
| `picture`, `picture_kind` | Profile `images[]`, with `picture` and `pictureKind` as legacy lead-image fields | Upload each image into the owner's PDS as a blob. Do not put a Cherishly or Supabase image URL in the portable record. |
| No Cherishly field yet | Optional profile `videos[]` | A short source video, poster, and optional captions are blobs on the owner's PDS. Cherishly would need an upload, processing, playback, and access-controlled media path before showing them. |
| Each `Light.id` and `household_id` | Listing record URI and `profile` Space record URI | One profile can have several listings. A listing must point to a profile in the same Space, written by the same account. |
| `meet`, `couple_mix`, `open_to`, `where` | Listing `meet`, `coupleMix`, `openTo`, `where` | Values become term objects. Existing Cherishly values can be mapped without dropping any choice. Unknown terms remain displayable and must not be guessed for matching. |
| `city`, `radius_km`, `other_vr`, `game`, `headline`, `note`, `boundaries`, `when`, `status` | Corresponding listing fields | `when` becomes `timing`; `on` means visible to permitted readers and `off` means hidden by compliant clients. |
| `verified`, `last_active`, `joined`, `written_by`, `posted_via`, `last_confirmed_at` | No portable profile field | These are service claims, workflow state, or derived activity. Verification needs a separate issuer-backed design. |
| `example` | Optional profile and listing `example` boolean | Not a service claim about a person but a statement that there is no person: the record is an operator-owned demonstration. A reader must not present it as a real person or let anyone try to contact it. Absent means an ordinary record; a reader must never infer the flag. |
| Chats and their messages | `com.opendatingprotocol.chat` and `chatMessage`, in the owner's own chat Space | A chat is portable. See "Chats" below. These are not profile fields. |
| Likes, matches without a chat, blocks without a chat, reports, assistant permissions | No portable record | Apps keep these under their own rules. A future shared feature would need its own record type and access design. |

`kind` currently uses `single`, `couple`, or `group`. For those values, writers use one, two, or at least two `people` respectively. Cherishly currently supports up to five people; the draft allows more, so Cherishly may decline a larger group without deleting or rewriting its source record. `pictureKind` currently recognizes `photo`, `avatar`, and `game-character`.

`images` is an optional ordered gallery of up to twelve profile images. Its first item is the lead image. Each item has an image blob, an optional kind (`photo`, `avatar`, or `game-character`), and optional alt text. Clients read `images` when present and fall back to `picture` on older records. New writers that also set the legacy `picture` and `pictureKind` fields must keep them equal to the first gallery item's blob and kind. An empty gallery is omitted; an absent gallery and picture mean no chosen image. Clients may display fewer images, but must preserve the rest when editing. The optional `videos` array supports up to three short videos as owner-hosted blobs. Its ordering is separate from images; clients without video support preserve it when editing. The [media design](MEDIA.md) gives the exact limits and explains what clients and hosts still need for playback.

For standardized choice values, use lower-case kebab-case in these records. For example, Cherishly's `in_person`, `woman_man`, and `talk_flirt` become `in-person`, `woman-man`, and `talk-flirt`; the reverse mapping restores its current values. A person's chosen gender words, interests, and written boundaries keep their original spelling and case. This conversion is mechanical and must not guess at an unfamiliar value.

`timing.kind` currently recognizes `open`, `now`, and `window`. `now` needs `until`; `window` needs `from` and `to`; `open` needs neither. Clients must handle unfamiliar kinds safely. A listing whose `status` is `off`, or whose time has ended, must not be shown in Browse. A client may apply its own matching and safety policy without altering the source record.

Only the link to its profile is required by the listing Lexicon. Cherishly writes all of the fields its current matching needs, as the example shows. An absent `meet`, `openTo`, or `where` means **unspecified**, not "anyone" or "everywhere". An absent or unfamiliar `status` must not be treated as `on`; an absent or unfamiliar `timing` must not imply immediate availability. A client may decline to show an incomplete listing in its own Browse without deleting it or narrowing its source record. An absent headline may be displayed using the linked profile's name, if the client chooses.

## Shared vocabulary and future fields

The fields above have shared meanings. Term arrays contain objects with a `value` string so a later optional label or context can be added without changing the array's element type. Open Dating Protocol documents common values used by its clients. A service-specific value should use that service's NSID, such as `com.example.preference.slowDating`, to avoid collisions. Matching on unfamiliar terms is an app decision; clients must not silently equate two different values.

| Field | Current shared values |
| --- | --- |
| `where` | `in-person`, `vrchat`, `resonite`, `chilloutvr`, `second-life`, `other-vr`, `game`, `call` |
| `openTo` | `friendship`, `talk-flirt`, `dating`, `casual`, `serious`, `meet-couple`, `group-fun`, `social`, `flirting`, `soft-swap`, `full-swap`, `same-room`, `invite-single`, `massage-tantra` |
| `coupleMix` | `woman-man`, `two-women`, `two-men` |
| `meet` | `couples`, `groups`, `Another word`, or a person's exact chosen gender word. This draft does not impose a gender hierarchy or equivalence rule. |

`massage-tantra` means giving and receiving massage or tantra between equals. It is never an offer of or a request for a paid service: money, donations and gifts are excluded. A client that offers the word says so where a person chooses it. The word stands for itself only; a client must not read `casual` or any other wish into it.

`boundaries` and `interests` are the writer's own words, not matching codes. `meet`, `openTo`, and `where` describe a person's wishes; the draft does not require two apps to use the same matching algorithm. More shared term meanings need agreement and examples before an interoperability claim.

After publication, a shared field may be added only as **optional**. Existing field names, types, constraints, and meanings stay stable. A client that edits a record it did not create must read the latest record and preserve fields it does not understand, including optional fields added later. It must not rebuild the record from only the fields in its own form. Unknown fields can be carried through, but adding arbitrary private fields directly to a shared record is discouraged because names can collide later.

An app's own fields belong in a separate record type under its own domain namespace, linked to the shared profile or listing URI. Such records do not require changing Open Dating Protocol. A new required field, renamed field, changed type or meaning, or incompatible access model requires a new Lexicon NSID and a migration plan. The current `com.opendatingprotocol.*` Lexicons are published for the Spaces public beta deployment; changes must preserve compatibility.

The included JSON Schemas are design aids for the examples and Cherishly mapping. Their `additionalProperties: true` accepts future data during testing; it is not the extension policy and does not make another client understand an unknown field. The Lexicons define the intended network record shapes and their string limits count UTF-8 bytes; JSON Schema string limits do not.

## Access, portability, and removal

The space authority decides who can read a Space. A Spaces-capable PDS can host a basic authority and list the accounts that wrote in a Space. Each dating app may build its own search from records it is allowed to read. No single Open Dating Protocol search service is required.

Spaces grant read access at the Space boundary. Any client authorized to read a dating Space can receive the records in it. Intimate tags follow the narrower policy below.

Clients use account DIDs and AT record URIs, and accept compatible accounts from independently operated PDS hosts. When a writer deletes a profile or listing, or access is revoked, compliant clients stop serving it and purge their own indexes and caches. Deletion cannot erase screenshots, backups, or copies already made by another party. Access revocation and account migration must be measured against the Spaces beta before a stronger promise is made.

## Intimate profile records

`com.opendatingprotocol.intimateProfile` is a separate portable record owned by
one individual. It lives at key `self` in a
[`com.opendatingprotocol.intimateSpace`](../lexicons/com/opendatingprotocol/intimateSpace.json)
Space that the same individual owns. For a couple or household, each partner
controls their own intimate record through their personal DID. The main dating
profile and listings omit the intimate values and their private Space URI.

The [record Lexicon](../lexicons/com/opendatingprotocol/intimateProfile.json)
carries an ordered list of tag IDs in `tags`, each paired with a human-readable
`{id,label}` in `tagLabels` in the same order. Readers can display labels for
unfamiliar IDs and should preserve those IDs when editing. `show` is the owner's
preference for seeing choices a match shares. `appIds` refers to the approved
app registry. `visibility` is `nobody`, `matches`, or `reciprocal`. Connected apps
may read `matches` records only with an active, verified match and consent from
both people. `reciprocal` is an audience available inside Cherishly.

Writer clients use a fresh `intimate-` key followed by 32 lowercase hex digits
for every revision and remove the previous record when saving an edit. An
owner-only record uses the native personal Space policy. A shared record uses
the native managed Space policy, which requires a valid app attestation and a
separate reader delegation for the exact intimate Space. The authority verifies
the native callback and checks the current match, consent and record anchor
before granting reads. See the [app integration contract](../docs/CHERISHLY-SPACES.md#private-intimate-tags)
for protected discovery and the current Cherishly match provider. The draft
does not define an interoperable way to attest a match formed elsewhere.

## Chats

A person's chats live in that person's own account and move with it. When an app closes, the chats stay.

**Space and records.** Each account has one chat Space of type [`com.opendatingprotocol.chatSpace`](../lexicons/com/opendatingprotocol/chatSpace.json), with the key `chats`. It holds two record types. A [`chat`](../lexicons/com/opendatingprotocol/chat.json) is one chat as the owner sees it, with a random TID as its key. A [`chatMessage`](../lexicons/com/opendatingprotocol/chatMessage.json) is one message of a chat. Its key is a TID that is the same in both people's copies. The chat Space is separate from the dating Space, because a Space can be read whole or not at all: sharing a profile must never share chats. Examples: [ordinary](examples/chat.json), [blocked](examples/chat-blocked.json), [couple](examples/chat-couple.json).

**What a chat holds.** `createdAt`, `updatedAt`, the name of the `app` it began in, a `kind` (`date` or `friends`; readers handle other values), optional `ended`, optional `blocked`, and the owner's private `note`. A chat also holds two values for reconnecting, `mine` and `peer`, described next. A message holds the key of the owner's `chat`, `mine` (true when the owner's side wrote it), `text` (at most 2,000 characters and 8,000 bytes), `createdAt`, and optionally `via` (`person`, `assistant` or `app`). When the owner's side wrote it, `person` may hold the `memberKey` of the person in the owner's own profile who wrote it. When the other side wrote it, `speaker` may hold a small number so that two people of the other side can be told apart without a name.

**Never name the other side.** Neither record type holds the other side's name, DID, handle, picture or link, except inside the text people wrote themselves. An app never edits or searches message text to find these.

**Reconnecting without names.** `mine` is a secret of 32 random bytes written as base64url without padding (43 characters). `peer` is a commitment to the other side: base64url without padding of the SHA-256 of

```text
"com.opendatingprotocol.chat.v1" + "\n" + {the other side's secret, as its base64url text} + "\n" + {the other side's DID}
```

`peer` is absent while the other side has no account yet, and is added later; a chat without it cannot reconnect. Without the secret nobody can test DIDs against `peer`, although DIDs can be listed. An app that holds both sides' records, each read from an account that is signed in to that app, joins them only when both commitments fit the two signed-in DIDs. A copied half in a third account therefore fits nothing. Test vector: secret `AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` (32 zero bytes) and DID `did:plc:aaaaaaaaaaaaaaaaaaaaaaaa` give `Nk51iyR6l0vGIT3RCErgNW4z5145I5UnBmSBIwr4KKM`. The same vector is in [`../tests/chat-commitment-vector.json`](../tests/chat-commitment-vector.json) and checked by `tests/check-space-lexicon.py`.

**Who may read.** The owner, through apps the owner signed in to, and the owner's backup home when one is chosen, under the same kind of policy as the profile. Sharing a profile with an app never shares chats. The operator of a home can technically read a Space it hosts, and there is no end-to-end encryption.

**Writing and showing messages.** An app writes each message to both sides' accounts. It shows as the other side's words only what came from the other side's own account, or was written by them in that app. What stands only in the reader's own copy is shown to that reader alone. A history that nobody confirmed is not proof in a report.

**Not connected.** When the two sides cannot be joined, the app shows the chat to read only, as "Someone from <app>": no name, no identifier, no link and no way to write. It never tells the reader why.

**Block.** The blocker's `mine` is removed and `blocked` is set. `peer` stays, and `own` is written: the commitment to the removed secret and the blocker's own DID, which is what the other side already holds as `peer`. An app that later meets both people keeps them apart when one side's `peer` equals the commitment of the other side, computed from `mine` or, in a blocked chat, given as `own`. One match is enough, so this also works when both blocked each other. `own` stands only in a blocked chat. It keeps people apart and nothing else: an app never connects, or shows anything, because of it. The other side's copy is not touched and the other side is not told. A chat with `blocked` never connects. Unblocking makes a new pair of secrets, and only where both sides are present.

**Ended.** A chat with `ended` on either side does not open by itself in another app; it is there to read. When the same two people start a new chat in that app, the app may show the older one as its history.

**Shared accounts.** The chats of a couple or group account belong to the account. A person who leaves it takes no chat along.

**Imported chats.** A new app may use imported chats only to show them to their owner. It must not use them for matching, advertising, AI training, mail or statistics.

**Deleting.** Deleting one's own account or one's own copy does not delete the other side's copy.

## Work before a public version

- Validate the published Lexicons and examples against each beta release before adopting it.
- Test each new Spaces beta release with a fictional profile, multiple listings, image and video blobs, two clients, and two independent PDS hosts before a home with members adopts it.
- Define cross-client vocabulary for matching terms and a safe policy for unfamiliar values.
- Prove profile migration, access withdrawal, and client cache purging with test accounts.
- Decide how a represented person can challenge or remove unwanted group-profile information, and how independent age or identity checks would be attested.
- Agree on shared retention and safety rules for clients. Until they exist, every client sets and publishes its own before it stores members' data.

## References

- [AT Protocol Lexicon specification](https://atproto.com/specs/lexicon)
- [AT Protocol Lexicon style guide](https://atproto.com/guides/lexicon-style-guide)
- [Spaces public beta schedule](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)
