# Moving an account to another home (same DID)

Moves an Open Dating Protocol account from one Spaces home (PDS) to another and keeps its
identity: same DID, same profile, listing, media and chats. Read the concept and the reasons for the
order in [`docs/ACCOUNT-MIGRATION.md`](../../docs/ACCOUNT-MIGRATION.md).

You need, before you start:

- the account's login on the source home;
- **the person's own recovery key**, a rotation key of the identity that is not held by either home
  (64 hex characters, and its curve: `k256` or `p256`). Without it the identity cannot be moved;
- a one-use invite code on the destination home;
- Node.js 22.18 or newer and `npm ci` in this folder (the identity and Space libraries).

```sh
cd tools/account-migration && npm ci
export ODP_MIGRATE_SOURCE_PASSWORD=...  ODP_MIGRATE_DEST_PASSWORD=...  \
       ODP_MIGRATE_INVITE_CODE=...      ODP_MIGRATE_RECOVERY_KEY=...
node migrate.mjs plan --did did:plc:... --source https://old.example --dest https://new.example \
  --export-dir ~/odp-export --allowed-app https://accounts.new.example/v1/apps/APP/client-metadata.json
```

`plan` signs in to the old home, lists the Spaces it holds, who will read each of them at the new home and what
stays behind, and stops at what would stop the move. It changes nothing. Then do everything up to and including
`verify` with `run`, which also needs the handle and the email address of the new account:

```sh
node migrate.mjs run --did did:plc:... --source https://old.example --dest https://new.example \
  --export-dir ~/odp-export --allowed-app https://accounts.new.example/v1/apps/APP/client-metadata.json \
  --handle NAME.new.example --email ADDRESS
```

Use a new `--export-dir` for each move. It and the state file hold the account's private data: keep them outside any
git checkout and delete them once the account is verified on the new home. The secrets are read from the environment only.

## What moves

| | At the new home |
| --- | --- |
| Public repository, and the files its records use | the same |
| Profile Space (`profile`) with listings, photos and videos | the same, read by the apps you name with `--allowed-app` |
| Chats (`chats`) | the same, read by **nobody** but the member. No dating app can be named for them |
| Intimate tags | the same, readable by **the member only**, until the app saves them again |
| Any other Space | the move stops and names it, until you move it with `--space` or leave it with `--leave-space`. One whose readers a service decides about arrives readable by the member only |
| Member lists, records in Spaces of other accounts | cannot be moved. The move stops and says so |

- **An app list belongs to one Space.** `--allowed-app URL` names an app for the profile Space and never for the
  chats or the intimate tags. `--allowed-app SPACE=URL` names it for exactly that Space.
- **The chats** move with the member (`spec/PROTOCOL.md`). The only app a chat policy may name is the member's
  backup home, and it is not carried over by default: see [The backup home](#the-backup-home). An app that could
  not read the chats at the old home is refused, whatever the options say.
- **The intimate tags** were shared through a service of the old home, which must not go on deciding who reads
  them. The member's app shares them again from the new home by saving them, which makes a new Space.

## The order

1. Ask the member not to use the account until the move is done.
2. `plan`, then `run`. If a step stops, read why, and run the same command again: it goes on where it stopped. That also
   works when the old home dies after the identity has moved: the rest needs only the export.
3. Let the member's app sign in at the new home, save the intimate tags again and set up the backup home again.
4. `node migrate.mjs verify ...` and read its result.
5. `node migrate.mjs deactivate-source ...` with the same `--did`, `--source`, `--dest` and `--export-dir`. It repeats the
   verification and asks the old home once more whether anything was written there since the export.
6. Delete the export folder.

## The steps

Each step can also be run alone, and a step can be repeated after an interruption; progress is recorded in
`<export-dir>/migration-state.json`.

1. `export`: public repository, each Space's private data, policy, records and blobs, from the source. What
   would stop the import later stops here, before anything has moved: a missing `--allowed-app`, a damaged file, an
   alpha address inside a record, a Space that would stay behind.
2. `create-account` (needs `--handle` and `--email`): the same-DID account on the destination, deactivated,
   with the public repository and its files imported.
3. `switch-identity`: one PLC update signed with the recovery key. The destination's signing and
   key-agreement keys and the new handle replace the old ones; the recovery key stays first in the rotation list.
   Right before, the export is checked again and compared with the source: if anything was written, added, deleted or
   shared differently there since the export, the step stops and asks for a new `export`. It also stops when a photo or
   video is larger than the new home takes, and names the file: the operator there raises `PDS_BLOB_UPLOAD_LIMIT`, or the
   member replaces the file at the old home.
4. `activate`.
5. `import-spaces`: for each Space, create it with its policy, import its private records, then upload the
   blobs. **This is after activation on purpose**: a home refuses to create a Space on a deactivated account.
   Importing replaces a whole Space, so a finished Space is on record and skipped from then on.
6. `verify`: every record identical to the export, every blob byte for byte, anonymous reads of a private
   blob refused, each policy as planned, the identity pointing at the destination. A record that is missing is a
   `FAIL`; a record that the member changed or deleted at the new home since the import is only a `note`.

`run` never switches the old account off. `deactivate-source` does, and requires a clean `verify` first.

**Repeating is safe.** `run` and `import-spaces` never replace what the member wrote at the new home. If the old home
was used after the move, export again: a Space that nobody used at the new home is then replaced by the newer
export, and one that was used stays as it is and stops the import. Add what is missing at the new home with the app,
or pass `--overwrite-destination SPACE`, which **destroys everything written in that Space at the new home**.

**When the new home fails.** Until the old account is deleted there is a way back: `node migrate.mjs switch-back ...` with
the same `--did`, `--source`, `--dest` and `--export-dir`, the recovery key and the old home's password. It gives the identity
exactly the entry it had before `switch-identity` (home, keys and handle), switches the old account on again if it was
off, and switches the one at the new home off if that home answers. What was written at the new home in between does not come
back with it. The export folder holds the record of the old entry, so delete it only when the new home has proven itself.

**Moving back to a home the member lived on before.** That home usually still has the old account, switched off, with the
Spaces as they were. The tool stops before anything has moved, because those Spaces would be readable again by their
old readers. Save what is needed from them, let the operator of that home delete the old account, and run the same
command again.

## Options worth knowing

A SPACE is written as `profile`, `chats`, `TYPE/KEY` or its whole address `at:space/DID/TYPE/KEY`.

- `--allowed-app URL` (repeat) or `--allowed-app none`, and `--allowed-app SPACE=URL` or `SPACE=none`. A Space policy
  names the apps allowed to read it by their address at the old home. The tool will not copy such a policy unchanged;
  say what the new home admits. Without a Space it means the one ordinary Space of the move, usually the profile. If
  two could be meant, the tool stops and asks for the longer form.
- `--space SPACE` (repeat): move exactly these. Any other Space the source holds then has to be left on purpose.
- `--leave-space SPACE` (repeat): leave this Space on the source. It is lost when the source is switched off.
  `--leave-space public` means what was written to the public repository after it was imported.
- `--overwrite-destination SPACE` (repeat), or `public` for the public repository: import again and destroy what was
  written there since.
- `--source-gone`: the source is gone for good. It needs an export and the account that `create-account` made: `node migrate.mjs
  switch-identity --source-gone ...` moves with the export as it is, and `run` does the rest. Without the option the step
  stops, because nobody can tell whether the account was used after the export. "Gone" means no connection, no answer in
  time, or a web server that answers in its place (502, 503, 504, or a page that is not JSON). A home that answers with an
  error of its own is not gone, and the option does not hide that.
- `--keep-rotation-key DIDKEY` (repeat): keep a rotation key that the identity has now, for example a backup home's. A key
  it does not have is refused, so a typing mistake gives nobody power over the identity.
- `--accept-state-loss`: move although the Space has a member list or other writers, which are lost.
- `--source-alpha`: the source home still runs the Spaces alpha. The alpha writes a Space address with the
  word `space` after the authority; the tool then asks that home in its own form and reads every answer as a
  beta address. **The beta cannot read the alpha's Space archives** (the Space reference in them is in the old
  form), so from an alpha source the tool does not use `getRepo`, `exportSpaceMeta` or `importRepo`: it reads
  every record with `listRecords` and the blobs with `getBlob`, and on the destination creates the Space,
  uploads the blobs, then writes the records one by one with `putRecord` (`validate: false`). `verify` then
  compares every record and blob with the export as usual. The alpha's member list cannot be moved (the tool
  stops and asks for `--accept-state-loss`, then the readers have to be admitted again on the new home); writers
  other than the owner cannot be listed with the owner's login on the alpha, so only the member list is checked.
  An early alpha that cannot list an account's Spaces needs every Space named with `--space`.
  - `--convert-alpha-content` (only with `--source-alpha`) rewrites every record value that is **exactly** an
    alpha-form Space address or Space-record address to the beta form, and nothing else (keys, other text, numbers and
    blob references stay as they are). Text that only contains an address is not rewritten, and still stops the export.
    Use this when the records point at Spaces the move keeps.
- `--accept-alpha-content` migrates records that hold an alpha-form address inside their content as they are. Without it
  such a record stops the export, from a beta home too: a beta archive is imported unchanged, so there the app that owns
  the record has to correct it first. The addresses inside stay in the alpha form and lead nowhere.
- `--plc-url`: the identity directory. It defaults to the public one. Any test must pass a private one.
- `--recovery-key-type k256|p256`.

## The backup home

A backup home (a [standby home](../../docs/STANDBY-HOME.md)) holds a rotation key of the identity and is named in the
policies of the profile and of the chats. The move carries over neither, unless you say so: a backup that can no
longer take the account over must not go on reading it, and after a takeover the chats name nobody either.

- **Default: choose it again.** After the move the member's app removes the old enrolment (the backup then deletes its
  copy, which still holds the profile and the chats from before the move) and enrols at a backup for the new home.
- **Keep the same one:** pass its key and its client address for both Spaces. All three belong together.

  ```sh
  --keep-rotation-key did:key:... \
  --allowed-app profile=https://accounts.new.example/v1/apps/APP/client-metadata.json \
  --allowed-app profile=https://accounts.backup.example/v1/standby/client-metadata.json \
  --allowed-app chats=https://accounts.backup.example/v1/standby/client-metadata.json
  ```

- **Moving to the backup home itself:** do not keep it. A home is no backup of itself.

## Rate limits

A home limits what one account and one address may do: 3000 requests in 5 minutes, 5000 write points an hour (2 for
each record written), 1000 file uploads a day, 30 sign-ins in 5 minutes.

- **From a beta home** a Space goes over in one call, whatever its size, and reading takes one request for each 100
  records. A member with 1,500 messages and 100 photos moves inside the limits.
- **From an alpha home** every record is written on its own, so about 2,500 records an hour.

At a limit the tool stops, says until when, and loses nothing: run the same command again then. The operator of the new
home can lift the limits for this tool with that home's own bypass key (`PDS_RATE_LIMIT_BYPASS_KEY` in its `pds.env`).
Put it in a file that only you can read and name the file; the key is sent to the new home only, and is in no message:

```sh
export ODP_MIGRATE_DEST_BYPASS_KEY_FILE=/etc/open-dating-protocol/pds.env
```

The file holds the key alone or is the `pds.env` itself. `ODP_MIGRATE_DEST_BYPASS_KEY` takes the key directly.

## Downtime

Between `switch-identity` and the end of `import-spaces` the account is served by the new home but its
private Spaces are empty or incomplete, so a viewer sees no profile for a few seconds. Run steps 3 to 5 straight
after each other. From an alpha home with thousands of chats it takes longer; the profile goes first.

## Test

`node --test` here runs the tests, whole moves between two stand-in homes among them; they need no packages and no
network. The end-to-end lab, `bash demo/migration-run.sh` from the repository root (Linux or WSL, Docker), starts real
homes and a private PLC in a network with no outbound access. It moves a fictional member with a profile that two dating
apps read, a photo, a video, a chat that her backup home reads, and intimate tags, then a second one from an alpha home.
It proves that the two apps and the backup cannot read the chats at the new home, that a Space cannot be created before
activation, and everything above. It never touches the public PLC.
