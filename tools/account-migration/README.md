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

Replace `plan` with `run` to do everything up to and including `verify`. Both `--export-dir`
and the state file hold the account's private data: keep them outside any git checkout and delete them
once the account is verified on the new home. The secrets are read from the environment only.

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
   blobs. **This is after activation on purpose**: the alpha server refused to create a Space on a deactivated account.
6. `verify`: every record identical to the export, every blob byte for byte, anonymous reads of a private
   blob refused, the policy as expected, the identity pointing at the destination.

`run` never switches the old account off. Do that yourself, after reading `verify`'s result:
`node migrate.mjs deactivate-source ...` (it requires a previous clean `verify` and repeats verification before switching the source off).

## Options worth knowing

- `--allowed-app URL` (repeat) or `--allowed-app none`. A Space policy names the apps allowed to read it by
  their address at the old home. The tool will not copy such a policy unchanged; say what the new home admits.
- `--space AT-URI` (repeat) for Spaces other than the dating profile Space, in the beta form
  `at:space/DID/TYPE/KEY`; `--collection NSID` (repeat) for other record collections to verify.
- `--source-alpha`: the source home still runs the Spaces alpha. The alpha writes a Space address with the
  word `space` after the authority; the tool then asks that home in its own form and reads every answer as a
  beta address. **The beta cannot read the alpha's Space archives** (the Space reference in them is in the old
  form), so from an alpha source the tool does not use `getRepo`, `exportSpaceMeta` or `importRepo`: it reads
  every record with `listRecords` and the blobs with `getBlob`, and on the destination creates the Space,
  uploads the blobs, then writes the records one by one with `putRecord` (`validate: false`). `verify` then
  compares every record and blob with the export as usual. The alpha's member list cannot be moved (the tool
  stops and asks for `--accept-state-loss`, then the readers have to be admitted again on the new home); writers
  other than the owner cannot be listed with the owner's login on the alpha, so only the member list is checked.
  A record whose content holds an alpha-form address (a listing's `profile` field points at its profile that
  way) is never migrated silently: the export stops and names the choice.
  - `--convert-alpha-content` rewrites every record value that is **exactly** an alpha-form Space address or
    Space-record address to the beta form, and nothing else (keys, other text, numbers and blob references stay
    as they are). Text that only contains an address is not rewritten, and still stops the export. Use this when
    the records point at Spaces the move keeps.
  - `--accept-alpha-content` migrates such records as they are. The addresses inside stay in the alpha form and
    the app that owns the records has to rewrite them afterwards.
- `--plc-url`: the identity directory. It defaults to the public one. Any test must pass a private one.
- `--recovery-key-type k256|p256`.

## Downtime

Between `switch-identity` and the end of `import-spaces` the account is served by the new home but its
private Space is empty or incomplete, so a viewer sees no profile for a few seconds. Run steps 3 to 5 straight
after each other.

## Test

`node --test` here runs the unit tests. The end-to-end lab, `bash demo/migration-run.sh` from the repository
root (Linux or WSL, Docker), starts two homes and a private PLC in a network with no outbound access, moves a
fictional member with a photo and a video, proves that the Space cannot be created before activation, and checks
everything above. It never touches the public PLC.
