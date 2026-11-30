# Moving an account to another home (same DID)

Moves an Open Dating Protocol account from one Spaces home (PDS) to another and keeps its
identity: same DID, same profile, listing and media. Read the concept and the reasons for the
order in [`docs/ACCOUNT-MIGRATION.md`](../../docs/ACCOUNT-MIGRATION.md).

You need, before you start:

- the account's login on the source home;
- **the person's own recovery key**, a rotation key of the identity that is not held by either home
  (64 hex characters, and its curve: `k256` or `p256`). Without it the identity cannot be moved;
- a one-use invite code on the destination home;
- Node.js 22 or newer and `npm install` in this folder (the identity and Space libraries).

```sh
cd tools/account-migration && npm install
export ODP_MIGRATE_SOURCE_PASSWORD=...  ODP_MIGRATE_DEST_PASSWORD=...  \
       ODP_MIGRATE_INVITE_CODE=...      ODP_MIGRATE_RECOVERY_KEY=...
node migrate.mjs plan --did did:plc:... --source https://old.example --dest https://new.example \
  --export-dir ~/odp-export --allowed-app https://accounts.new.example/v1/apps/APP/client-metadata.json
```

Before export or `run`, [capture the source membership roster](../../docs/ACCOUNT-MIGRATION.md#before-export-and-cutover)
for each memberspace Space and check the access prerequisites for personal and managed Spaces.
If export refuses because it found archived policy state or additional writers,
confirm the access restoration plan before retrying with `--accept-state-loss`.
Before switching identity, confirm the destination can serve each Space's
intended readers. For an admitted-member check, arrange a destination-allowlisted
app and a member. `--allowed-app none` cannot support that check. Repeated
`--allowed-app` values replace the allowlist for every selected Space in one
invocation. Before switching identity, plan separate export, import and verify
groups for Spaces that need different lists (see the guide above).

Replace `plan` with `run` and supply the destination `--handle` and `--email` to do everything
up to and including the owner's `verify`. Keep the private export, roster and state file
outside any git checkout until cutover and final checks are complete, then delete them.
The secrets are read from the environment only.

## The steps

Each step can also be run alone, and a step can be repeated after an interruption; progress is recorded in
`<export-dir>/migration-state.json`.

1. `export`: public repository, each Space's private data, policy, records and blobs, from the source.
2. `create-account` (needs `--handle` and `--email`): the same-DID account on the destination, deactivated,
   with the public repository imported.
3. `switch-identity`: one PLC update signed with the recovery key. The destination's signing and
   key-agreement keys and the new handle replace the old ones; the recovery key stays first in the rotation list.
4. `activate`.
5. `import-spaces`: for each Space, create it with its policy, import its private records, then upload the
   blobs. **This is after activation on purpose**: the alpha server refuses to create a Space on a deactivated account.
6. `verify` (as owner): every record identical to the export, every blob byte for byte, anonymous reads of a private
   blob refused, the policy as expected, the identity pointing at the destination.

After import, restore access according to the Space policy. For memberspace,
restore the existing member DIDs and their original read/write permissions
on the destination as the owner with `com.atproto.memberspace.putMembers`. Obtain a fresh
Space credential as an admitted member through a destination-allowlisted app and use it
to verify the profile, listing and each image/video on the destination. After both the
owner's `verify` and the admitted member's checks pass, run
`node migrate.mjs deactivate-source ...` yourself. The command checks for a clean owner
`verify`. You are responsible for confirming the admitted member's checks before running it.

## Options worth knowing

- `--allowed-app URL` (repeat) or `--allowed-app none`. A Space policy names the apps allowed to read it by
  their address at the old home. The tool will not copy such a policy unchanged; say what the new home admits.
- `--space AT-URI` (repeat) for Spaces other than the dating profile Space; `--collection NSID` (repeat) for
  other record collections to verify.
- `--plc-url`: the identity directory. It defaults to the public one. Any test must pass a private one.
- `--recovery-key-type k256|p256`.

## Downtime

Run identity switch, activation and import close together to limit the time the
destination Space is empty or incomplete. Existing members regain access after
their permissions are restored and they obtain a fresh destination credential.
Confirm access as an admitted member before deactivating the source.

## Test

`node --test` here runs the unit tests. The end-to-end lab, `bash demo/migration-run.sh` from the repository
root (Linux or WSL with Docker Compose and OpenSSL), starts two homes and a private PLC in a network with no outbound access, moves a
fictional member with a photo and a video, proves that the Space cannot be created before activation, and checks
everything above. It never touches the public PLC.
