# Protocol changes

## 29 December 2026

- `massage-tantra` is now a shared `openTo` value: giving and receiving massage or tantra between equals, never for
  money, donations or gifts. Cherishly and Cherry Seed have written it since November 2026, but the list of shared
  values did not have it. The vocabulary is open, so no Lexicon, JSON Schema or existing record changes, and a client
  that does not know the word keeps treating it as an unfamiliar one. A test now compares the shared values of
  `where`, `openTo` and `coupleMix` with the words the sample app writes.

## 28 December 2026

- Wording only; no record, field, Space type or rule about records changed. Three sentences spoke of the time before
  any real dating data existed. They now say what an operator tests before members use a home and before each new
  beta release, and that a client sets and publishes its own retention and safety rules until shared ones exist.
- The listing example now shows a profile in its owner's own dating Space (key `profile`), as the text has asked for,
  not in the legacy shared Space.

## 23 December 2026

- Draft 0.5 adds chats you keep. A new Space type `com.opendatingprotocol.chatSpace` (key `chats`) holds two new
  record types, `com.opendatingprotocol.chat` and `com.opendatingprotocol.chatMessage`, so a person's chats live in
  the person's own account and survive when an app closes. A chat holds a secret of its owner (`mine`) and a
  commitment to the other side (`peer`), so two copies can be joined without any name, DID, handle or link stored.
  After a block the secret is gone and `own` stands in its place, so an app keeps the two apart, also when both blocked.
  The rules are in the new "Chats" chapter of `PROTOCOL.md`. Nothing that existed changed: the profile, listing,
  dating Space and intimate records keep their meaning, and an app that ignores the new types keeps working.
  Likes, matches without a chat, blocks without a chat and reports still stay with the app.
  `tests/check-space-lexicon.py` now also checks both Space types, the three examples and the commitment test vector.
  Its Space-type check accepts a capital letter in the name part of a collection NSID (such as `chatMessage`),
  which the NSID rules allow.

## 3 December 2026

- Space and Space-record addresses are written in the AT Protocol Spaces beta form, not the
  alpha form. A Space is `at:space/{authorityDid}/{type}/{skey}`; a record in it adds
  `/{authorDid}/{collection}/{rkey}`. The Lexicon definitions in this repository did not change; the
  `profile` pattern in `listing.schema.json` and the examples follow the new form. A client that
  stored alpha-form addresses converts them (the alpha put the word `space` after the authority
  and started with `at://`; the beta starts with `at:space/` and then the authority) and must not write
  the old form again.

## 16 November 2026, later

- Profiles and listings gained an optional `example` boolean. `true` marks an
  operator-owned demonstration record for which no person exists. A client must
  not present it as a real person and must not offer to contact it; the field is
  absent on every ordinary record and must never be inferred. It is written by
  the home operator, not by a dating client, and it replaces nothing: a
  demonstration profile is still a complete, valid profile. This exists because a
  fresh home has an empty dating Space, so a client has nothing to develop
  against until someone loads data that cannot be mistaken for real people. It
  was deliberately added as a record field rather than left to naming
  conventions, since a reader must be able to refuse a demonstration record
  without parsing a display name.

## 16 November 2026

- `com.opendatingprotocol.listing.profile` now accepts the full Space record URI
  as a bounded string. The standard Lexicon `at-uri` format rejects the
  additional `/space/...` path segments, so the earlier declaration could not
  validate a real dating Space profile link. Clients must check that the URI
  points to `com.opendatingprotocol.profile/self` by the listing's own author
  in the same Space. This relaxes an unusable validation constraint.
- Listings gained optional `createdBy` so a client can find its own TID listing
  after a failed local save. Other clients preserve the field.
- Profile `people[].memberKey` remains optional for older records. When present,
  it is stable and unique within that profile; Cherishly writes it for each
  person. Requiring it under this NSID would invalidate already valid records.
