# Protocol changes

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
