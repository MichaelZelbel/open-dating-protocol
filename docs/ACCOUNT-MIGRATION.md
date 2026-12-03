# Moving an ODP dating profile to another PDS

The account DID and its Space records can move to another Spaces-capable PDS.
The account holder must keep an independent PLC recovery private key. The PDS
receives only its public `did:key` during signup. A host-held key alone does not
prove user control.

The same sequence is automated, with checks and a resumable progress record, by
[`tools/account-migration`](../tools/account-migration/README.md). The sequence was exercised
on 16 November 2026 with two PDSs and a third authority inside an isolated Docker network
with a private PLC, and on 18 November 2026 it moved the first real account (the operator's
own) from the public home to the Cherishly home, using the ad-hoc scripts that the tool
replaces. The tool itself has so far been proven in a repeatable lab
(`bash demo/migration-run.sh`: fictional accounts, a private PLC, never the public one). In
each run the account kept its DID, profile, image and MP4, the DID document changed to the
new PDS and its signing/KEM keys, the destination was activated and the source deactivated.
No synthetic public PLC identifiers were created.

**What passed on the beta (3 December 2026).** `bash demo/migration-run.sh` passed all 22 checks twice in a row on each of two
Docker hosts (a rootful daemon and a rootless one), in the isolated lab (internal network, private PLC at commit `29f1a70`,
postgres `sha256:81e77a48...c2e`, fictional accounts, nothing left behind). It has two moves:

- **Beta to beta** (steps 1 to 7 of the lab): a fictional member moves with the same DID, her public repository, her private
  Space (imported whole with `com.atproto.space.importRepo`), her image and her video from one home to another, and the lab verifies
  every record and blob from the destination. Both homes run the beta PDS image
  `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93` (PDS 0.4.6000).
- **Alpha to beta** (steps 8 and 9): a second fictional member leaves a home that runs the Spaces alpha image
  `ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741` and moves to a beta home,
  with `tools/account-migration --source-alpha` run exactly as an operator would run it. This is the path for the live homes.

**Alpha to beta, what the lab showed.**
- The beta cannot read or import the alpha's Space archives (the Space reference inside them is in the old `at://.../space/...`
  form, and the beta's library refuses it). With `--source-alpha` the tool therefore reads every record with `listRecords` and every
  blob with `getBlob`, creates the Space on the destination, uploads the blobs, and writes the records one by one. Records and blobs
  are verified identical to the export, and the moved Space and records carry beta-form addresses (`at:space/...`).
- The alpha's member list cannot be moved: the tool stops until you accept the loss with `--accept-state-loss`, and the readers have to
  be admitted again on the new home.
- A record whose content holds an alpha-form address (a listing's `profile` field points at its profile that way) is not migrated
  silently. The export stops and names the choice. With `--convert-alpha-content` the tool rewrites every record value that is exactly
  an alpha-form Space or Space-record address to the beta form, and nothing else; the lab shows the listing's `profile` field arriving as
  `at:space/{did}/com.opendatingprotocol.datingSpace/profile/{did}/com.opendatingprotocol.profile/self` with its other values untouched.
  Text that merely contains an address is not rewritten and still stops the export. With `--accept-alpha-content` the records move as
  they are, and the app that owns them has to rewrite the addresses afterwards.
- **An in-place image swap does not work.** `bash demo/alpha-swap-run.sh` writes an account with a Space using the alpha image, stops
  it, and starts the beta image on the same data directory: the beta PDS starts but never becomes healthy (`503`). Its database carries
  migrations from the alpha that the beta does not know ("database has migrations from a newer version"), so the beta's own tables
  (`spaces_migration_state`, `kemKeyState`) are never created, even with `PDS_SPACES_MIGRATION=disabled`. Alpha homes move only by
  account migration, never by changing the image.

**The order matters (re-checked on the beta: it still holds).** A deactivated account cannot create a Space
(`AccountDeactivated`; the lab asserts it on the beta), and a Space must exist before its private data can be imported. So the
private import comes after the identity switch and the activation, not before. An earlier
version of this page put it before; on the real server that fails.

1. On the source PDS, export the public repo CAR with
   `com.atproto.sync.getRepo`. For each joined Space, export its private STAR
   with `com.atproto.space.getRepo` while signed in as the owner, its policy with
   `com.atproto.space.getSpace`, and its records with `listRecords`. Use
   `com.atproto.space.listBlobs` and `getBlob` to save every referenced blob
   byte for byte, with its CID and MIME type. (From an alpha home there is no archive: see the alpha-to-beta notes above.)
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
6. Verify the profile, listing and each image/video from the destination as
   owner and as another admitted Space member. Only then deactivate the
   source with `com.atproto.server.deactivateAccount`.

This is a migration procedure, not an automatic backup. The live ODP PDS has
daily local backups, but an encrypted off-host restore has not been proven.
The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warned that alpha data may not migrate smoothly to the beta, so moving a home
from the alpha to the beta is an account migration, not an upgrade in place, and it must
repeat this proof with the beta software before promising seamless transfer; the alpha-to-beta lab above is that proof.
Addresses in an alpha export are converted to the beta form by the tool (see its README). Deletion from a source cannot erase another party's
screenshots, exports or retained backup.
