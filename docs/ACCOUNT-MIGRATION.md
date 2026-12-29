# Moving an ODP dating profile to another PDS

The account DID and its Space records can move to another Spaces-capable PDS.
The account holder must keep an independent PLC recovery private key. The PDS
receives only its public `did:key` during signup. A host-held key alone does not
prove user control.

## What moves, and who reads it afterwards

The sequence below is automated, with checks and a resumable progress record, by
[`tools/account-migration`](../tools/account-migration/README.md). It asks the old home which Spaces the
account holds, and none of them is left behind silently.

- **The profile Space moves**, with the listings, photos and videos. Its policy names each dating app by an
  address at the old home, so the operator says with `--allowed-app` which apps read it at the new one.
- **The chats move with it by default, and arrive closed.** At the new home nobody reads them but the member. A
  dating app reads a member's chats as the member's own session, never through the chat Space's policy, so
  no dating app can be named for them; the tool also refuses any app that could not read them at the old home. The
  app list of the profile never applies to the chats: it belongs to one Space.
- **The intimate tags move by default and arrive readable by their owner only.** Their policy names a service of the old
  home that decides who else reads them, and that home must not go on deciding. The member's app shares them again
  from the new home by saving them, as a new revision in a fresh Space.
- **The backup home is not carried over by default**, neither its rotation key nor its place in the policies of the
  profile and the chats. Its key belongs to the arrangement with the old home, a backup that can no longer take the
  account over must not go on reading the chats, and a takeover leaves the chats without a named reader too
  ([STANDBY-HOME.md](STANDBY-HOME.md)). After the move the member's app removes the old enrolment, so the
  backup deletes its copy, and enrols again. To keep the same backup instead, keep its key and name it for both Spaces;
  the tool's README has the options. Do not keep it when the new home is the backup home itself.
- **Any other Space stops the move** until the operator moves it (`--space`) or leaves it behind (`--leave-space`).
  Member lists, and records the account wrote in Spaces of other accounts, cannot be moved: the tool says so and stops.

**In this order:** ask the member not to use the account, `plan`, `run`, let the member's app sign in at the new home and set up
the backup and the intimate tags again, `verify`, `deactivate-source`, delete the export folder. The tool compares
the old home with the export right before the identity moves and again before the old account is switched off. If the
member wrote anything there in between, it stops and asks for a new export. It never imports over what the member
wrote at the new home unless it is told to destroy exactly that (`--overwrite-destination`). If the new home fails, `switch-back`
gives the identity the entry it had before the move, signed with the member's recovery key, as long as the old account exists.

**If the old home dies on the way.** After the identity has moved, `run` finishes the move from the export. Before that, a move
is still possible once the export and the account at the new home are there: `switch-identity --source-gone`, then `run`. What
the member wrote at the old home after the export is lost then, so the operator has to say it with that option.

## What has been proven

The sequence was exercised
on 16 November 2026 with two PDSs and a third authority inside an isolated Docker network
with a private PLC, and on 18 November 2026 it moved the first real account (the operator's
own) from the public home to the Cherishly home, using the ad-hoc scripts that the tool
replaces. The tool itself has so far been proven in a repeatable lab
(`bash demo/migration-run.sh`: fictional accounts, a private PLC, never the public one). In
each run the account kept its DID, profile, image and MP4, the DID document changed to the
new PDS and its signing/KEM keys, the destination was activated and the source deactivated.
No synthetic public PLC identifiers were created.

**What passed on the beta.** On 3 December 2026 `bash demo/migration-run.sh` passed twice in a row on each of two
Docker hosts (a rootful daemon and a rootless one), in the isolated lab (internal network, private PLC at commit `29f1a70`,
postgres `sha256:81e77a48...c2e`, fictional accounts, nothing left behind). That lab moved a profile Space only. On 28 December 2026
it was extended by chats, intimate tags, a backup home, a public picture and the way back, and passed all 34 checks on one rootful Docker
host. It has two moves:

- **Beta to beta** (steps 1 to 7b of the lab): a fictional member moves with the same DID, her public repository and its picture, her
  private Spaces (each imported whole with `com.atproto.space.importRepo`), her image and her video from one home to another, and
  the lab verifies every record and blob from the destination. Two dating apps and her backup home then ask the new home for her
  Spaces, each with its own key: the apps read the profile, and none of the three gets the chats or the intimate tags. She writes,
  changes and deletes messages at the new home, the whole move runs again, and all of that is still there. At the end `switch-back` gives
  her identity the entry it had before, and her old home serves her again. Both homes run the beta PDS image
  `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93` (PDS 0.4.6000).
- **Alpha to beta** (steps 8 and 9): a second fictional member, whose backup home is named for the chats again, leaves a home that runs the Spaces alpha image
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
  they are, and the app that owns them has to rewrite the addresses afterwards. A beta home can hold such records too, from an
  earlier move with that flag: its export stops in the same way, but its archive cannot be converted on the way, so the app corrects
  the record at the old home first, or the operator accepts it as it is.
- Writing the records one by one counts against the new home's limit of 5000 write points an hour for one account, 2 for each record. A
  member with more than about 2,500 records reaches it. The tool stops, says until when, and the same command goes on from there; the
  operator of the new home can lift the limit for the tool with that home's bypass key. From a beta home a whole Space is one call.
- **An in-place image swap does not work.** `bash demo/alpha-swap-run.sh` writes an account with a Space using the alpha image, stops
  it, and starts the beta image on the same data directory: the beta PDS starts but never becomes healthy (`503`). Its database carries
  migrations from the alpha that the beta does not know ("database has migrations from a newer version"), so the beta's own tables
  (`spaces_migration_state`, `kemKeyState`) are never created, even with `PDS_SPACES_MIGRATION=disabled`. Alpha homes move only by
  account migration, never by changing the image.

## The sequence, call by call

**The order matters (re-checked on the beta: it still holds).** A deactivated account cannot create a Space
(`AccountDeactivated`; the lab asserts it on the beta), and a Space must exist before its private data can be imported. So the
private import comes after the identity switch and the activation, not before. An earlier
version of this page put it before; on the real server that fails.

1. On the source PDS, list the account's Spaces with `com.atproto.space.listSpaces` and
   decide about each one. Export the public repo CAR with
   `com.atproto.sync.getRepo`. For each Space that moves, export its private STAR
   with `com.atproto.space.getRepo` while signed in as the owner, its policy with
   `com.atproto.space.getSpace`, and its records with `listRecords`. Use
   `com.atproto.space.listBlobs` and `getBlob` to save every referenced blob
   byte for byte, with its CID and MIME type. Note the revision of each Space and of the public
   repository. (From an alpha home there is no archive: see the alpha-to-beta notes above.)
2. Ask the source PDS for a service-auth token scoped to
   `com.atproto.server.createAccount` for the destination PDS. Create the
   same-DID account on the destination with that token and a one-use invite.
   It starts deactivated. Import the public CAR with `com.atproto.repo.importRepo`
   (this works while deactivated) and upload the files that
   `com.atproto.repo.listMissingBlobs` names.
3. Compare the revisions with the source again, and export again if one differs. Compare the size of each saved blob with
   `blobUploadLimit` in the destination's `com.atproto.server.describeServer`: a larger one would be missing after the move. Ask the destination for `com.atproto.identity.getRecommendedDidCredentials`.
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
   new home's addresses instead of copying it, for each Space on its own.
   `importRepo` replaces the whole Space, so never repeat it once the member uses the new home.
6. Verify every record and each image/video from the destination as
   owner, and that no app reads a Space it was not named for. Compare the revisions with
   the source once more. Only then deactivate the
   source with `com.atproto.server.deactivateAccount`.

This is a migration procedure, not an automatic backup. Each live home makes
a daily local backup and sends an encrypted copy of it to another server. Such a copy was decrypted and checked, but
starting a whole home from one on a new server has not been proven.
The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
warned that alpha data may not migrate smoothly to the beta, so moving a home
from the alpha to the beta is an account migration, not an upgrade in place, and it must
repeat this proof with the beta software before promising seamless transfer; the alpha-to-beta lab above is that proof.
Addresses in an alpha export are converted to the beta form by the tool (see its README). Deletion from a source cannot erase another party's
screenshots, exports or retained backup.
