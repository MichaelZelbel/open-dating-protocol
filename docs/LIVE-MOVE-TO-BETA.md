# Moving the two live homes from the Spaces alpha to the beta

Both live homes run the Spaces **alpha** (`_health` 0.5.57). The beta PDS cannot start on an alpha data directory (it answers
503, see [ACCOUNT-MIGRATION.md](ACCOUNT-MIGRATION.md)), so each home is moved **account by account**: a fresh beta home takes the
place of the alpha on the **same hostname**, and every account is imported from an export taken just before, with its DID, handle,
profile, listing and picture unchanged. This page is the runbook. It was rehearsed end to end on copies of both homes' latest
backups (see "The rehearsal"). **Nothing in it has been run on a live home.** Running it is an outward step that needs Michael's go.

| | Home A, the public home | Home B, Cherishly's home |
| --- | --- | --- |
| Where | AX41 (`ssh godspeed-archon`), `https://pds.opendatingprotocol.com` | Hostinger `srv2071491.hstgr.cloud` (2.24.145.105), `https://pds.cherishly.date` |
| Installed by | `install.sh` + `install-production-authority.sh` | `install-home.sh` |
| Container, data | `odp-pds`, `/var/lib/open-dating-protocol/pds` | same names on its own server |
| Accounts that move | the authority `did:plc:d3dxmnets3bsqzyrkuja6alw` | the authority `did:plc:mb6s6qlxmjqipgqtnhrsn6gr`, Michael `did:plc:egri2lbf5mvhismb4ylxndro` |
| Moved by another command | the ten `did:web` examples `demo-01` to `demo-10` | |
| Not moved | Michael's old account (deactivated, its identity points at B) | the test account `did:plc:rrkyzvq5vgcmtshp7zmtz7kf` (see "Open decisions") |
| Other services | account service, standby service (`/v1/standby/*`), offsite backup | account service, offsite backup |

## What stays and what changes

- **Stays:** hostnames, ports (`127.0.0.1:31338`), the web server and its certificates, every handle, every DID, every account
  password (the destination account gets the password the account has today, so Cherishly's stored credentials stay valid), the
  Space policies (they name apps by `https://accounts.<home>/v1/apps/...`, an address that does not change), the standby's key in
  Michael's identity, the data directories of the account service, the standby and the examples.
- **Changes:** the PDS image (the patched beta, built by `deploy/pds-patched/build.sh`), the PDS data directory (new and empty at
  the start), the PDS's own rotation key and JWT secret (new), every account's **signing key and key-agreement key** in its
  identity, and the form of Space addresses (`at://DID/space/TYPE/KEY` becomes `at:space/DID/TYPE/KEY`, in `space.json`,
  `admission.env` and inside the records, see below).
- **Does not carry over on its own:** the alpha's Space member lists. The export keeps them (`members.json`) and `readmit` puts them
  back. The standby service's copy of Michael is refreshed by its next sync once the standby code is updated (step 12).

## Same hostname: how it is handled

The alpha is **stopped and its data directory kept aside, untouched**; the beta starts fresh on the same hostname and the same local
port, behind the same web server; each account is created on it **with its existing DID** and filled from the export.

1. Before the alpha is stopped, `move-home.mjs export` reads every account from it (public repository, every Space record and
   blob, the member list, the account's email) **and asks the alpha for the one-use permission to create that account on the
   beta** (`com.atproto.server.getServiceAuth`, signed by the account's own signing key, valid 50 minutes). With the same
   hostname the beta checks it as addressed to itself (`did:web:<hostname>`). The alpha cannot be asked later, it is off.
2. The alpha is stopped, `pds` is renamed to `pds.alpha-<date>`, `pds.env` and `deploy.env` are copied to `*.alpha`.
3. `install.sh --resume` starts the beta on a new empty `pds` directory. It is a normal beta home with an authority-less database.
4. `move-home.mjs import` creates each account (deactivated, with its public repository), signs the identity update, activates the
   account, creates its Spaces, uploads blobs, writes records one by one and verifies everything against the export.
5. Nothing of the alpha is deleted until Mission Control's final check on cherishly.love has passed.

The tool's `switch-identity` normally skips the identity update when the identity already points at the destination; on the same
hostname it points there already, so it now compares the **keys**: it updates when the published signing or key-agreement key is not
the destination's.

## PLC operations (one per `did:plc`, none for `did:web`)

Every operation is one `plc_operation` update, signed with a rotation key that is **not** the old home's, sent to
`https://plc.directory`. It replaces the signing key (`verificationMethods.atproto`) and the key-agreement key
(`atproto_kem`) with the beta's (`getRecommendedDidCredentials`), puts the beta's new rotation key where the old home's was, and
leaves handle (`alsoKnownAs`) and service endpoint as they are (the hostname does not change).

| Identity | Rotation keys today (last 8 characters) | Signs | Rotation keys after |
| --- | --- | --- | --- |
| A authority `d3dx...` | `H8UURyQb` (its recovery key, k256), `yud2jGyH` (home A's PDS key) | `H8UURyQb` | `H8UURyQb`, the new A key |
| B authority `mb6s...` | `WhHmpqTd` (recovery, k256), `Q8EYXLMB` (home B's PDS key) | `WhHmpqTd` | `WhHmpqTd`, the new B key |
| Michael `egri...` | `o4QLndDH` (Cherishly's managed recovery key, P-256), `Q8EYXLMB` (home B's PDS key), `adWpEHLD` (the standby service's key) | `o4QLndDH` | `o4QLndDH`, the new B key, `adWpEHLD` (kept with `--keep-rotation-key`) |
| test account `rrky...` | `qKY25sY7` (nobody holds it), `Q8EYXLMB` | not planned by default | |
| `demo-01` to `demo-10` (`did:web`) | none | no PLC operation | `examples.mjs rebase` then `load` republishes each `did.json` with the beta's keys |

Nothing needs Michael's own signature: every key is held by Mission Control or by Cherishly's database (below). The old homes' PDS
keys (`yud2jGyH`, `Q8EYXLMB`) leave every identity; the alpha data directory kept aside still holds them in `pds.env.alpha`, and so
holds the means to **roll back** (below).

## Credentials: where each comes from

Never type a value into a command line or a chat; each goes into a file in a `0700` directory (`/root/odp-move`) and the tool reads
it from there. Shred the directory at the end (`find /root/odp-move -type f -exec shred -u {} +; rm -rf /root/odp-move`).

| Credential | Source | Held? |
| --- | --- | --- |
| A authority password and recovery key | `/etc/open-dating-protocol/authority.env` on the AX41 (`ODP_SPACE_AUTHORITY_PASSWORD`, `ODP_SPACE_AUTHORITY_RECOVERY_KEY`); also the secrets store under the same names | yes |
| A PDS admin password (for the one-use invites) | `/etc/open-dating-protocol/pds.env` | yes |
| A examples: ten passwords and signing keys | `/var/lib/open-dating-protocol/examples/state.json` (in the daily backup) | yes |
| B authority password | secrets store `ODP_CHERISHLY_HOME_AUTHORITY_PASSWORD`, also in B's `authority.env` | yes |
| B authority recovery key | secrets store `ODP_CHERISHLY_HOME_RECOVERY_KEY` (`{"did": ..., "privateKeyHex": ...}`); it is **not** on server B. Write it to the scratch directory only for the window | yes |
| Michael's password and recovery key | Cherishly's database `odp_managed_accounts.encrypted_secret`, read with a single SELECT and opened with `ODP_MANAGED_ENCRYPTION_KEY` (store) by `tools/account-migration/managed-credentials.mjs`, using `SUPABASE_CHERISHLY_ACCESS_TOKEN` (store), project `gojnbrpqnmzbatjoogvs`. `MICHAEL_ODP_RECOVERY_KEY` in the store is **not** a key of this identity; do not use it | yes, checked in the rehearsal: the key is the identity's first rotation key and the password logs in |
| B PDS admin password | `/etc/open-dating-protocol/pds.env` on B | yes (it is in B's backup too) |
| SSH to B | `C:/godspeed/secrets/claude-desktop_ed25519`, user `root` | yes |
| Not needed for the move | `ODP_SEALING_KEY_B64`, `ODP_STANDBY_TOKEN_OPEN_DATING`, `ODP_CHERISHLY_APP_KEY_B64`; the first two are used only in the standby check (step 12) | yes |

Backups of B arrive encrypted on the AX41 (`/srv/odp-offsite-backups/peers/cherishly-home`); they open with
`ODP_CHERISHLY_HOME_BACKUP_AGE_IDENTITY` (store), which is how the rehearsal obtained a copy of B.

## Timing and downtime

Measured in the rehearsal (AX41, copies, everything prebuilt): from the moment the alpha is stopped to the last check, **A 29 s, B 17 s**
(A: the authority plus ten `did:web` examples; B: three accounts). The live hosts add: starting the container, `install.sh --resume`,
and the service reinstall of step 9. Plan **a 30-minute window per home and expect 3 to 8 minutes of real unavailability**. The
home is read-only before the alpha stops (the account service is stopped at the start; Cherishly must not write during the window).
The permission saved by `export` expires after 50 minutes, so export and import must happen in the same window.

**Order: home A first, then home B.** A holds no member profile that is shown anywhere, so it is the safe place to meet a surprise,
and B's window starts only after A passed every check and the final check of step 11. During B's window the standby copy of
Michael on A is untouched, and a takeover is not attempted.

## Before the window (no change to a live home)

On the host of the home (A: `ssh godspeed-archon`; B: `ssh -i C:/godspeed/secrets/claude-desktop_ed25519 root@2.24.145.105`):

```sh
# 1. The merged code, from a clean copy (never edit the running install in place)
install -d -m 0700 /root/odp-move && cd /root/odp-move
#    on Michael's machine:  git -C dev/open-dating-protocol archive <merged-sha> | ssh <host> 'mkdir -p /root/odp-move/src && tar -x -C /root/odp-move/src'
cd /root/odp-move/src && bash deploy/pds-patched/build.sh        # prints odp-pds-lab:4766ef1ef622 (the digest-pinned beta, patched)
(cd tools/account-migration && npm ci)

# 2. A fresh backup of the alpha, proven and copied off the host
systemctl start odp-pds-backup.service
bash /opt/open-dating-protocol-pds/verify-backup.sh "$(ls -t /var/backups/open-dating-protocol/odp-pds-*.tar.gz | head -1)"
systemctl start odp-pds-offsite.service        # then check /var/lib/open-dating-protocol/offsite-last-success

# 3. What each identity says now (read only), to compare with afterwards
for did in <each did:plc>; do curl -fsS https://plc.directory/$did/log/audit > /root/odp-move/plc-$did.json; done
```

Credentials, home B only: on Michael's machine `. dev/godspeed-engine/scripts/secrets.sh`, then
`node tools/account-migration/managed-credentials.mjs --project-ref gojnbrpqnmzbatjoogvs --token-env SUPABASE_CHERISHLY_ACCESS_TOKEN --out managed.json`
and copy `managed.json` (mode 600) and a file `authority-recovery.json` holding `{"privateKeyHex": "..."}` from
`ODP_CHERISHLY_HOME_RECOVERY_KEY` to `/root/odp-move/` on B with `scp` (never echo them).

Plan, then preflight (both only read and log in; the plan lists every account it leaves out and why):

```sh
cd /root/odp-move/src/tools/account-migration
# Home A:
node move-home.mjs prepare --home-url https://pds.opendatingprotocol.com --config-dir /etc/open-dating-protocol \
  --export-root /root/odp-move/exports --out /root/odp-move/plan
# Home B:
node move-home.mjs prepare --home-url https://pds.cherishly.date --config-dir /etc/open-dating-protocol \
  --managed /root/odp-move/managed.json --authority-recovery-key-file /root/odp-move/authority-recovery.json \
  --export-root /root/odp-move/exports --out /root/odp-move/plan
node move-home.mjs preflight --plan /root/odp-move/plan/plan.json
```

`preflight` must say, for every planned account: the identity points at this home, the key we hold is rotation key N of M, the keys
to keep are in the identity, the login works. **Stop if any line says FAIL.**

## The window (per home)

Each step lists its check. Stop at the first failed check and use the rollback.

```sh
CONFIG=/etc/open-dating-protocol; PDSDIR=/opt/open-dating-protocol-pds; DATA=/var/lib/open-dating-protocol
TODAY=$(date +%Y%m%d); TOOL=/root/odp-move/src/tools/account-migration; PLAN=/root/odp-move/plan/plan.json
compose() { docker compose --env-file $CONFIG/deploy.env -f $PDSDIR/compose.yaml "$@"; }
```

1. **Quiet the home.** Mission Control pauses Cherishly's calls to the home. Then
   `systemctl stop odp-authority-service.service odp-pds-health.timer odp-authority-health.timer`.
   Check: `curl -fsS https://accounts.<home>/health` now fails; `curl -fsS https://pds.<home>/xrpc/_health` still says `0.5.57`.
2. **Export** (the alpha still answers): `node $TOOL/move-home.mjs export --plan $PLAN`.
   Check: `export: all N account(s) passed`; each account's folder under `/root/odp-move/exports` has `account.json`,
   `service-auth.json`, `repo.car` and a `spaces/` folder; Michael's has one profile, one listing, one blob.
3. **Stop the alpha and keep its data aside.**
   ```sh
   compose stop pds
   cp -p $CONFIG/pds.env $CONFIG/pds.env.alpha; cp -p $CONFIG/deploy.env $CONFIG/deploy.env.alpha
   mv $DATA/pds $DATA/pds.alpha-$TODAY
   install -d -m 0700 $DATA/pds && chown 1000:1000 $DATA/pds
   ```
   Check: `docker ps` shows no running `odp-pds`; `ls $DATA` shows `pds.alpha-$TODAY` and an empty `pds`.
4. **New secrets for the new PDS** (the admin password stays; the account service uses it):
   ```sh
   sed -i "s/^PDS_JWT_SECRET=.*/PDS_JWT_SECRET=$(openssl rand -hex 32)/; s/^PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=.*/PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)/" $CONFIG/pds.env
   ```
5. **Start the beta** (builds nothing new: the image was built before the window):
   `bash /root/odp-move/src/deploy/self-host/install.sh --resume`.
   Check: `curl -fsS http://127.0.0.1:31338/xrpc/_health` says `0.4.6000`; `https://pds.<home>/xrpc/_health` says the same (the
   web server reaches it on the same port); `sed -n s/^PDS_IMAGE=// $CONFIG/deploy.env` is the `odp-pds-lab:` tag.
6. **Import**: `ODP_MOVE_DEST_ADMIN_PASSWORD=$(sed -n 's/^PDS_ADMIN_PASSWORD=//p' $CONFIG/pds.env) node $TOOL/move-home.mjs import --plan $PLAN`,
   then `node $TOOL/move-home.mjs readmit --plan $PLAN`.
   Check: `import: all N account(s) passed` (it stops at the first account that fails; every account's own `verify` compares every
   record and blob with the export, and the Space policy with the alpha's), `readmit: all N account(s) passed`.
   Spot check by hand: `curl -fsS https://plc.directory/<did>/data` shows the new signing key and `https://pds.<home>` as service.
7. **The authority service's setup step** (finds the moved authority and its Space, rewrites `space.json` in the beta form):
   `bash /root/odp-move/src/deploy/self-host/install-authority.sh`.
   Check: it prints `Verified ODP authority ... and private dating Space at:space/...`; `grep spaceUri $CONFIG/space.json` shows
   `at:space/`.
8. **The did:web examples (home A only)**: install the new `examples.mjs` (`install -m 0750 /root/odp-move/src/deploy/authority-service/examples.mjs /opt/open-dating-protocol-admission/examples.mjs`),
   then `cd /opt/open-dating-protocol-admission && node examples.mjs rebase && node examples.mjs load`.
   Check: `load` prints ten identities live, ten new accounts, twenty records written, 29 blobs read back; `node examples.mjs status`
   shows ten documents published and ten accounts present.
9. **Reinstall the services on the new PDS** (idempotent; they refresh the account-service files, rewrite `ODP_SPACE_URI` in
   `admission.env` from `space.json`, restart the services and the health timers):
   A: `bash /root/odp-move/src/deploy/self-host/install-production-authority.sh`.
   B: `bash /root/odp-move/src/deploy/self-host/install-home.sh` (it reuses `/root/odp-home.env`; it also checks DNS, mail and the
   partner app, which must pass).
   **Not rehearsed** (see below). Check: `curl -fsS https://accounts.<home>/health`, `systemctl is-active odp-authority-service.service`,
   `curl -fsS https://accounts.<home>/v1/config` shows the beta-form `spaceUri`.
10. **Checks on the finished home** (all read-only):
    - `curl -fsS https://pds.<home>/xrpc/com.atproto.server.describeServer` answers; a password reset mail test is not part of this move.
    - Each moved DID: `plc.directory/<did>` shows `https://pds.<home>`, the new keys; compare with the `plc-<did>.json` saved before.
    - Home B: Mission Control logs in as Michael through Cherishly and sees profile, listing and picture; the listing's `profile`
      field reads `at:space/did:plc:egri2lbf5mvhismb4ylxndro/.../profile/.../self`.
    - Home A: `node examples.mjs status`; the account service answers `GET /v1/config`; the standby answers
      `GET https://accounts.opendatingprotocol.com/v1/standby/health`.
11. **Backup, then wait.** `systemctl start odp-pds-backup.service odp-pds-offsite.service`; check the new archive passes
    `verify-backup.sh` and `offsite-last-success` moved. Un-pause Cherishly. **Do not delete `pds.alpha-$TODAY`, `pds.env.alpha`,
    `deploy.env.alpha` or `/root/odp-move/exports`** until Mission Control's final check on cherishly.love has passed.
    Run A fully, including this step, before B's window opens.

After both homes:

12. **Standby service on the AX41** (it runs old code that does not know the beta): `cp /root/odp-move/src/deploy/standby-service/*.mjs /opt/open-dating-protocol-standby/`,
    `(cd /opt/open-dating-protocol-standby && npm ci --omit=dev --ignore-scripts)`, `systemctl restart odp-standby-service.service`.
    Check: `GET /v1/standby/health` is ok; after one poll interval the standby status for Michael (enrollment status call with
    `ODP_STANDBY_TOKEN_OPEN_DATING`) shows a fresh `lastSyncAt` and the copy's profile and listing in the **beta form**.
13. **Cherishly's side (not part of this repository):** the app must speak the beta Space address form
    (cherishly#171 and its PR #172) and its `ODP_HOMES` setting must carry `spaceUri` in the form `at:space/DID/TYPE/KEY` for both
    homes. Both must be live **before** home B's window, or Cherishly reads nothing for the minutes after the move.
14. **Final check, then cleanup** (Mission Control): after the final check on cherishly.love passes, the alpha directories are packed
    into an encrypted archive on the AX41 (`age`, recipient of the offsite key) and removed from the live host after an agreed
    retention; `shred` `/root/odp-move`; delete the images this move built that are no longer used.

## Rollback

The alpha data directory is untouched until the final check passes, so the home can always return to the alpha.

- **Before step 6 changed any identity** (or if `import` stopped at its first account before `switch-identity`): nothing outside the
  host changed. `compose stop pds; mv $DATA/pds $DATA/pds.beta-failed-$TODAY; mv $DATA/pds.alpha-$TODAY $DATA/pds;`
  `cp -p $CONFIG/pds.env.alpha $CONFIG/pds.env; cp -p $CONFIG/deploy.env.alpha $CONFIG/deploy.env; compose up --detach;`
  then `systemctl start odp-authority-service.service odp-pds-health.timer odp-authority-health.timer`. Check:
  `_health` says `0.5.57`, the account service answers.
- **After identities were switched** (the PLC now holds the beta's keys): first put every switched identity back,
  `node $TOOL/move-home.mjs rollback --plan $PLAN` (each is signed by the same key as the move; it restores rotation keys, signing
  and key-agreement keys, handle and service exactly as `plc-before.json` of that account says; an account never switched is
  skipped), check each DID against the `plc-<did>.json` saved before the window, then the steps above. Everything the beta
  accepted after the move is lost (nothing is expected: Cherishly is paused).
- **After the final check passed:** there is no rollback; the move is final. Forward fixes only.
- Home A's `did:web` examples: `rebase` keeps `state.json.before-rebase`; to go back, restore it over `state.json` and put the
  alpha's `examples/did` documents back from the backup (`odp-pds-*.tar.gz` contains `examples/`).

The rehearsal exercises the rollback after a complete move (all identities restored exactly, the alpha started again on its untouched
data and every account read its Space), so the second case is proven.

## The rehearsal (3 December 2026)

`sudo bash demo/live-move-rehearsal.sh A|B --restore DIR --plc-logs DIR --secrets DIR` restores a home's backup into an alpha lab
(the alpha image `ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741`), rebuilds the
real DIDs in a private PLC (`odp-plc-lab:29f1a70`, did-method-plc `29f1a70e...`) by replaying their **public** operation logs (read with
GET from `plc.directory`, nothing is ever posted to it; the replay ends in the same operation as the public log), then runs this
runbook's commands against it: `prepare`, `preflight`, `export`, the alpha stop, a fresh beta home (`odp-pds-lab:4766ef1ef622`, the
digest-pinned beta `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93` with its patch)
on the same hostname, `import`, `readmit`, `initialize-authority.py`, the examples (home A), the checks, the PLC rollback, and the alpha
again. The lab network has no outbound access; the restored data is the real home's secrets, so it lives in a `0700` directory and is
shredded when the run ends.

What it proves, for each account:

| Account | Moved | What was checked |
| --- | --- | --- |
| A authority `d3dx...` | yes | same DID and handle, new signing and key-agreement keys, rotation keys `H8UURyQb` + new key, its `main` Space recreated, its 11 members admitted again and equal to the alpha's list, `initialize-authority.py` finds it |
| A `demo-01` to `demo-10` | yes (by `examples.mjs rebase` + `load`) | ten accounts created on the beta from the saved keys and passwords, ten documents republished with the beta's keys, twenty records, 29 blobs read back through Space credentials |
| A Michael (old, deactivated) | not moved | deactivated on A, the identity points at B; stays only in the kept-aside alpha data |
| B authority `mb6s...` | yes | as A's authority, with its 1 member |
| B Michael `egri...` | yes | same DID, handle and password; rotation keys `o4QLndDH` + new key + the standby's `adWpEHLD`; profile and listing identical to the alpha's, the listing's `profile` address in the beta form, the picture byte for byte, an anonymous read of it refused, the Space policy identical |
| B test account `rrky...` | moved only in the lab, with the old home's key | see "Open decisions" |

And for the whole home: the rollback puts every identity back exactly as the public log says, and the alpha starts again on its
untouched data directory with every account able to log in and read its Space.

**Not rehearsed:** the host-level pieces that live outside the PDS container: `install.sh --resume` (it builds the image the lab
builds, but on the live host it also edits systemd units), `install-production-authority.sh` / `install-home.sh` (service files,
ACLs, timers, the web server), the account service itself against the beta, and the standby service's first sync from a beta home.
Steps 5, 9 and 12 have checks for exactly these. The standby service's behaviour with the beta (importRepo takeover, reading a
beta home) is covered by `demo/standby-run.sh`; its reading of the **alpha** home B until B moves is the old code's, unchanged.

## Open decisions (they need Michael)

1. **The go.** Running this on either live home is outward-facing (it makes both homes unavailable for minutes and rewrites the
   public identity records of three accounts). Michael decides the day; Mission Control then runs it.
2. **The test account `did:plc:rrkyzvq5vgcmtshp7zmtz7kf`** (handle `c-29eff0849b2d4d95.pds.cherishly.date`, made on 18 November
   during the standby tests, no row in Cherishly's database, an empty Space). Nobody holds its own recovery key (`qKY25sY7`), and its
   password is unknown. It can only be moved by signing with the old home's key `Q8EYXLMB` after an admin password reset on the alpha,
   and then the old home's key stays **first** in its rotation list. The runbook does **not** move it (`prepare` leaves it out).
   Recommended: retire it. After the move its DID still names `pds.cherishly.date`, where the account will not exist.
3. **Cherishly's own release** (step 13) must be live first; that is Cherishly's repository, not this one.
