# Moving an ODP dating profile to another PDS

The account DID and its Space records can move to another Spaces-capable PDS.
The account holder must keep an independent PLC recovery private key. The PDS
receives only its public `did:key` during signup. A host-held key alone does not
prove user control.

[`tools/account-migration`](../tools/account-migration/README.md) automates the move
and owner verification with a resumable progress record. The operator restores and
verifies reader access before switching off the source. The sequence was exercised
on 16 November 2026 with two PDSs and a third authority inside an isolated Docker network
with a private PLC, and on 18 November 2026 it moved the first real account (the operator's
own) from the public home to the Cherishly home, using the ad-hoc scripts that the tool
replaces. The tool itself has so far been proven in a repeatable lab
(`bash demo/migration-run.sh` from the repository root on Linux or WSL with Docker Compose
and OpenSSL). It uses fictional accounts and a private PLC. In
each run the account kept its DID, profile, image and MP4, the DID document changed to the
new PDS and its signing/KEM keys, the destination was activated and the source deactivated.
No synthetic public PLC identifiers were created.

**The order matters on the alpha server.** A deactivated account cannot create a Space
(`AccountDeactivated`), and a Space must exist before its private data can be imported. So the
private import comes after the identity switch and the activation, not before. An earlier
version of this page put it before; on the real server that fails.

## Before export and cutover

Sign in as the owner on the source PDS and check each Space's policy with
`com.atproto.space.getSpace`. For a memberspace policy, call
`GET /xrpc/com.atproto.memberspace.listMembers` with the Space URI as `space`
and the owner's bearer token. Save each member's DID and `read` and `write`
flags in a private file. Pass any returned cursor on the next request as
`cursor` and continue until no cursor is returned. Personal Spaces use owner
access. For a managed Space, confirm the destination managing party and how
it will restore authorized access. Use the roster RPC only for memberspace.

Export stops if it finds archived policy state or writers besides the owner.
Before retrying `export` or `run` with `--accept-state-loss`, confirm that
you have captured the access state the tool cannot transfer and have a plan
to restore it under that Space's policy.

Before `run` or the identity switch, confirm that each destination Space can
support its intended readers. For admitted-member verification, arrange a
member and an app allowlisted by the destination Space. A policy with no
admitted app, including one selected by `--allowed-app none`, cannot support
that check. Stop before moving identity if you cannot arrange the access
needed for your Spaces.

Pass each destination app's client metadata URL with a separate
`--allowed-app` flag. The resulting list replaces the allowlist for **every**
Space selected in that invocation. If Spaces need different lists, plan
separate Space groups before switching identity. Export each group with its
own `--export-dir` and `--space` selection while the source still serves the
account. Create the destination account, switch identity and activate once
using the primary export. Then use each group's export directory, Space
selection and app list for separate `import-spaces` and `verify` calls. Confirm
all groups and their intended readers before deactivating the source.

## Migration sequence

1. On the source PDS, export the public repo CAR with
   `com.atproto.sync.getRepo`. For each joined Space, export its private STAR
   with `com.atproto.space.getRepo` while signed in as the owner, its policy with
   `com.atproto.space.getSpace`, and its records with `listRecords`. Use
   `com.atproto.space.listBlobs` and `getBlob` to save every referenced blob
   byte for byte, with its CID and MIME type.
2. Ask the source PDS for a service-auth token scoped to
   `com.atproto.server.createAccount` for the destination PDS. Create the
   same-DID account on the destination with that token and a one-use invite.
   It starts deactivated. Import the public CAR with `com.atproto.repo.importRepo`
   (this works while deactivated).
3. Ask the destination for `com.atproto.identity.getRecommendedDidCredentials`.
   With the user's independent recovery private key, sign a PLC operation that
   changes the PDS service endpoint, the handle and the signing/KEM verification
   methods to the destination values. Keep the user's recovery public key first in
   the new rotation-key list. Read back the PLC document and verify the changes.
4. Activate the destination with `com.atproto.server.activateAccount`. From here
   the account is live on the new home but its private Space is still empty, so keep
   steps 4 and 5 close together.
5. For each Space: create it on the destination with its policy
   (`com.atproto.space.createSpace`), import its private STAR with
   `com.atproto.space.importRepo`, **then upload the saved blobs**, using
   `com.atproto.repo.uploadBlob`, and verify each returned CID equals the manifest.
   Uploading blobs before the STAR import allowed garbage collection to remove them.
   A policy that names apps names them by their address at the old home; give the
   new home's addresses instead of copying it.
6. Restore access according to each Space's policy. For memberspace, call
   `com.atproto.memberspace.putMembers` as the owner to restore the saved member
   DIDs and permissions. Verify the profile, listing and each image/video as
   owner. For admitted-member access, sign in as that member, obtain a fresh
   Space credential through a destination-allowlisted app, and verify the same
   data with that credential. Deactivate the source with
   `com.atproto.server.deactivateAccount` after all owner and reader checks pass.

This is a migration procedure, not an automatic backup. The live ODP PDS has
daily local backups, but an encrypted off-host restore has not been proven.
The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warns that alpha data may not migrate smoothly to the beta. A live beta
upgrade must repeat this proof with its actual software before promising
seamless transfer. Deletion from a source cannot erase another party's
screenshots, exports or retained backup.
