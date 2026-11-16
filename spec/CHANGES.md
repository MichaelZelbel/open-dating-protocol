# Protocol changes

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
