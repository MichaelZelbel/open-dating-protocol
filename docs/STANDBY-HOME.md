# Standby homes

A **standby home** is a second Open Dating Protocol home that keeps a live copy of a member's dating profile and can take the account over if the member's primary home disappears. The member never does or chooses anything for Open Dating: the dating app that manages the member's account does every step on the member's behalf with keys it already holds.

Status: built and proven in the isolated lab only (private PLC, fictional accounts, see [the proof](#what-was-proven-in-the-lab)). Spaces is a public beta and the standby lab passes on the beta image (`bash demo/standby-run.sh`, 44 checks on 29 December 2026, on the beta PDS image `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93`, PDS 0.4.6000). The five open points about the beta are answered under [What the beta changed](#what-the-beta-changed).

## The idea in one paragraph

Every managed member has a **primary home** (for Cherishly, a Cherishly-run home) and a **standby home** (by default the public Open Dating home). The member's AT Protocol identity (a `did:plc`) lists the standby's key as a low-ranked rotation key. The standby reads the member's profile Space like any other allowed app, keeps a copy that follows every change, and stores the member's media. If the primary home is gone, an operator runs one command on the standby. The standby uses its rotation key to move the identity to itself, re-creates the account under the same DID, restores records and media, and hands new credentials to the enrolling app. Apps that already know the DID find the profile at the new address.

## Who holds what

| Party | Holds | Never holds |
| --- | --- | --- |
| Member | nothing, and does nothing | |
| Dating app (enrolling app) | the member's PLC recovery private key, the member's PDS password, its own bearer token for the standby, a delivery key pair per standby, a sealing key pair for opaque records | |
| Primary home | the account, signing key, Space data | |
| Standby home | a rotation key per enrolled member (ranked below the member's key), a copy of profile, listings and media, sealed blobs it cannot open, its own client attestation key | the member's recovery key, the member's PDS password, readable intimate data |

## Decisions and why

**The standby key ranks below the member's own key.** PLC lets a higher-ranked rotation key override an operation signed by a lower-ranked key within 72 hours. So anything the standby does to the identity, honest or not, can be undone by the app with the member's recovery key. The lab proves this with a drill: a rogue operation signed by the standby key is detected in the PLC log and overridden. The app should watch the PLC log (`standbyOperations` in the reference client) and expect standby operations only after it has seen a takeover.

**Intimate records are not copied in readable form.** The standby may read the profile Space only. The intimate Space is a different Space with a managed policy, and a standby that read it would hold sexual preferences in plaintext on a second home. That would add risk and no recovery value, because after a takeover the intimate Space must be re-created anyway with the app as its managing party. Instead the app reads the member's own intimate record as owner, encrypts it to a key only the app holds, and stores the ciphertext at the standby (`sealed/intimate`). After a takeover the app gets the ciphertext back, opens it and writes a fresh intimate Space on the new home. The standby can store it but never read it. The same mechanism carries any other record the app does not want a second home to read.

**Takeover is an operator command, not automatic.** The primary can look dead and not be dead (an outage, a network split, a bad deploy). An automatic takeover would then create two live homes for one identity: edits made on the primary after the last sync are lost or forked, and the primary's own rotation key and the standby's would both be rewriting the PLC entry. The 72-hour override limits the damage but does not remove it. So the standby only reports: the status call returns `primary.reachable` and `primary.unreachableSince`, and `takeover-cli.mjs run` refuses in three cases unless the operator says otherwise: the primary answers at all (see section 5), this standby's own polling has not seen it down for 30 minutes, or the copy was old when the home went down. If an operator later wants automation, the safe shape is: the standby alerts the app, the app confirms with its own checks (it can read the primary's health and the PLC log), and only then triggers takeover through a new, authenticated call. Not built.

**Handles change.** After a takeover the member's handle moves to the standby's domain (`river.pds-b...`). The old handle belonged to the dead home's domain and cannot be proven any more. Apps must identify members by DID.

**The standby is a Space reader, not a writer.** It is an allowed app in the member's Space policy with its own client metadata, signing attestations like any other app. It cannot write. At takeover it re-creates records as the account owner on its own home.

## Components

`deploy/standby-service/` (Node 24, no runtime dependency beyond `@atproto/crypto`, `@atproto/space` and `@did-plc/lib`):

* `server.mjs`: the HTTP API below, plus a polling loop that keeps copies current (`ODP_STANDBY_POLL_SECONDS`, default 60). Binds to loopback; the web server sends `/v1/standby/*` to it.
  The service runs at most two copy jobs at a time across polling and app requests. A busy service may ask the app to retry with `503 SyncBusy`. A sync holds its records and fetched media in memory up to the per-copy limits. Provision memory for two copies, temporary JSON encoding and the Node runtime.
* `takeover-cli.mjs`: the operator command (`list`, `plan <did>`, `run <did>`, `abort <did>`, `remove <did>`, with the flags of [section 5](#5-takeover) and [of `remove`](#when-the-app-cannot-remove-a-member); it never writes a member's live copy, so only the service process does). A flag or word it does not know is refused with the usage and exit code 2, before anything happens. Only this command needs the PDS admin password (`PDS_ADMIN_PASSWORD`), which lives in a separate root-only file, `standby-operator.env`; the long-running service's unit never loads it.
* `register-app.mjs`: registers an app and writes its bearer token to a mode-600 file.
* `app-client.mjs`: reference client for the enrolling app (PLC signing, enrollment, opt-out, switching, sealed records, takeover, receipt check, PLC log audit, 72-hour override). An app in another language follows the HTTP contract below.
* `odp-standby-service.service`, `standby.example.env`, `standby-operator.example.env`: systemd unit and settings (the operator file holds the PDS admin password and is not loaded by the unit).

`demo/standby-run.sh` runs the lab. The authority/accounts service and `install-home.sh` are unchanged.

### Installing on a home

The standby service is a separate process next to the accounts service. Install it by hand (the home installer is not changed by this feature):

1. Copy `deploy/standby-service` to `/opt/open-dating-protocol-standby`, run `npm ci --omit=dev --ignore-scripts` there.
2. Create the `odp-standby` user and `/var/lib/open-dating-protocol/standby` (mode 700, owned by `odp-standby`: `install -d -m 700 -o odp-standby -g odp-standby /var/lib/open-dating-protocol/standby`). Do this before step 4: what the commands of this guide make there as root is given to the owner of that folder. Copy `standby.example.env` to `/etc/open-dating-protocol/standby.env` (mode 600) and fill it. Copy `standby-operator.example.env` to `/etc/open-dating-protocol/standby-operator.env` (mode 600, root only) and put the PDS admin password there. On a home whose PDS limits requests (`PDS_RATE_LIMITS_ENABLED=true` in `pds.env`), also set `ODP_PDS_RATE_LIMIT_BYPASS_KEY` to the value of `PDS_RATE_LIMIT_BYPASS_KEY` from the same `pds.env`, see [The home's own limits](#the-homes-own-limits). The operator runs takeover with `set -a; . /etc/open-dating-protocol/standby.env; . /etc/open-dating-protocol/standby-operator.env; set +a; node takeover-cli.mjs ...`. The data directory holds the rotation keys and members' copies: encrypt the disk and back up only to places that are as protected.
3. Nothing to add by hand. The proxy that `install-home.sh` writes (`deploy/self-host/render-home-proxy.py`) already sends `/v1/standby/*` on the accounts host to the service on port 31360, and the shipped `deploy/authority-service/accounts.opendatingprotocol.com.caddy` does the same. Both are written again on every update, so the route stays. Until step 5 has started the service, calls to that path answer 502. A home with its own web server in front, not the one the installer makes, needs the route in its own configuration:

   ```text
   accounts.example.org {
     handle /v1/standby/* { reverse_proxy 127.0.0.1:31360 }
     reverse_proxy 127.0.0.1:31342
   }
   ```

4. Register each trusted app: `node register-app.mjs <app-id> /var/lib/open-dating-protocol/standby /root/<app-id>-standby.token`. The app id must also be registered in the home's `partners.json`; enrollment checks it.
5. Start `odp-standby-service`. `GET https://accounts.example.org/v1/standby/health` returns `{ok:true}`. It answers `503 NotWritable` when the service cannot write to its data folder. Then restart the service: before each start its unit gives the folder and everything in it to `odp-standby`.

**Updating:** put the new files in place, copy `odp-standby-service.service` to `/etc/systemd/system` too, then `systemctl daemon-reload` and restart the service. Release 0.3.4 and older left files of `register-app.mjs` and of a takeover with `--skip-chats` as root's, and the service could neither write nor delete those; the new unit gives them back at the start.

The home must publish `https://{accounts}/v1/standby/client-metadata.json`; this is the standby's client ID, the URL a member's Space policy lists.

## App contract

All calls are JSON over HTTPS to `https://{standby accounts origin}/v1/standby`. App calls carry `Authorization: Bearer <app token from register-app.mjs>`. An enrollment belongs to the app that began it; any other app gets `404 NotEnrolled` on every call except `begin`, which answers `409 AlreadyEnrolled` (a registered app is a vetted partner, and could therefore learn that an identity is enrolled or block a pending enrollment for up to 24 hours). Errors are `{error, message}`. Throughout, "member session" means a PDS session the app opens with the member's password on the member's primary home.

### Public

* `GET /config` returns `{protocol:1, homeName, standbyPds, clientId, pollSeconds}`. An app builds its "choose another standby" list from the homes it trusts.
* `GET /client-metadata.json` is the OAuth-style client metadata the PDS reads when the standby asks for a Space credential.
* `GET /health` returns `{ok:true}`, or `503 NotWritable` while the service cannot write to its data folder.

### 1. Enrollment

1. Generate a P-256 **delivery key pair** for this standby. Keep the private half.
2. `POST /enrollments/begin`

   ```json
   {"did": "did:plc:...", "recoveryKey": "did:key:z... (the member's public recovery key)",
    "deliveryKey": {"kty":"EC","crv":"P-256","x":"...","y":"..."}, "sharedAppIds": ["cherishly","city-walks"]}
   ```

   `memberEmail` (optional, one plain address of at most 254 characters) is the email the member signs in with after a takeover; see [Chats, and signing in at the new home](#chats-and-signing-in-at-the-new-home). An older app that sends none keeps working. A later `PUT /enrollments/{did}/settings` with `{"memberEmail": "new@example.org"}` replaces it and `{"memberEmail": null}` removes it (a call with only `sharedAppIds` leaves it alone). It is stored wrapped with `ODP_STANDBY_KEY_SECRET` like the rotation keys, never logged, never in a status answer (which only says `memberEmail: true|false`), and deleted with the enrolment.

   `sharedAppIds` are the app IDs in the member's Space policy; the standby recreates that policy after a takeover. The call checks that `recoveryKey` really is a rotation key of the DID and that the app is registered at this home. Response:

   ```json
   {"did": "...", "rotationKey": "did:key:z... (new, belongs to this enrollment)", "standbyClientId": "https://.../v1/standby/client-metadata.json",
    "standbyPds": "https://...", "expiresAt": 1700000000000, "space": "at:space/did/com.opendatingprotocol.datingSpace/profile"}
   ```

   A pending enrollment expires after 24 hours.
3. **PLC, signed with the member's recovery key.** Submit a normal `plc_operation` update to the PLC directory whose `rotationKeys` is the current list with `rotationKey` **appended** (lowest rank), and everything else unchanged. Keep the recovery key first. A PLC entry holds at most five rotation keys and a takeover adds the new home's own, so enrollment keeps one free: `complete` refuses with `409 NoKeyHeadroom` when the entry already has five, and a takeover is refused up front in the same case. The app removes an unused key with the member key first. (`addStandbyKey` in `app-client.mjs`.)
4. **Space policy, signed by the member session.** `com.atproto.space.updateSpace` on the primary home with the member's Space policy plus `standbyClientId` in `allowedApps`. A member who has a chat Space (`at:space/{did}/com.opendatingprotocol.chatSpace/chats`) gets the same on that Space, with `standbyClientId` as the **only** entry in `allowedApps` and `publicRead: true`, so the backup copies the chats too; without a backup the chat Space names nobody (`publicRead: false`). A member whose chat Space does not name the standby is simply not copied (`chat.state: "none"`). A member who withdraws chat backup later (the app removes the standby from the chat Space policy but keeps the profile backup) shows `chat.state: "failed"` and the last complete copy stays, because the home answers "no Space" and "not named" the same way; the app then calls `PUT /enrollments/{did}/settings` with `{"dropChats": true}`, which deletes the chat copy alone and sets the state to `none`.
5. `POST /enrollments/{did}/complete` with `{}`. The standby checks the key is on the PLC entry and ranks below `recoveryKey`, obtains a Space credential from the primary (proving it is an allowed reader), makes the first copy, and answers with the status object. Failures: `409 KeyNotInPlc`, `409 WrongRank`, `409 NotAllowedReader`.

Optional, for records the standby must not read: `PUT /enrollments/{did}/sealed/{name}` with `{"sealed": {...}}` where the object is `seal(appPublicKey, bytes)` from `seal.mjs` (ECDH-ES P-256 + AES-256-GCM, at most 256 KiB). `GET` returns it, `DELETE` removes it. The standby never has the key. The lab stores the intimate record this way.

### 2. Live copy and status

The standby keeps two times per member. `last_synced_at` is when the copy's content last changed (a member who changes nothing for weeks has an old one and a perfectly current copy). `last_ok_at` is when a poll last compared the copy with the home and found it current; the takeover uses that one to judge the age of the copy. The copy also holds the member's public repository, so an unchanged Space revision is not enough: each poll also compares the public repository's latest revision (`com.atproto.sync.getLatestCommit`) with the one in the copy, does a full sync when it moved, and moves `last_ok_at` forward only when the copy matches (or the home has no public repository for the account and the copy never held one). A revision that cannot be read leaves `last_ok_at` where it was. A home that was installed before `last_ok_at` existed gets it filled in from the last check that did not fail.

The standby polls each active enrollment (default every 60 s): a Space credential from the primary home named in the DID document, a MAC-authenticated `getLatestCommit` probe, and when the revision moved, `listRecords`, `listBlobs` and `getBlob` (every blob checked against its CID) plus the public repository CAR. Changes made by any app or the member are picked up; no app has to notify the standby.

Each home is polled on its own (up to eight homes at once), and its members one after the other, so a slow or silent home holds up only its own members. One member gets ten minutes for the profile and the chats together. A check that needs longer ends as failed, with `The home is too slow` as the reason; that is not an outage.

A copy can also go bad on the standby's own disk. A new copy is written out to the disk completely before it replaces the one before. Each check compares the size of every media file, and the first check after a start of the service and then one a day reads the whole copy back against its checksums. What is damaged is fetched from the member's home again. A media file is carried over into a new copy only when its size and its hash are right.

An app may force a sync:

* `POST /enrollments/{did}/sync` with `{}` runs a sync now and returns the status.
* `PUT /enrollments/{did}/settings` with `{"sharedAppIds": [...]}` updates the app list used to recreate the Space policy.

`GET /enrollments/{did}`:

```json
{"did":"...","status":"active","standbyPds":"https://...","standbyClientId":"https://...","rotationKey":"did:key:z...","keyInPlc":true,
 "enrolledAt":1700000000000,"lastSyncedAt":1700000000000,"lastCheckedAt":1700000000000,"spaceRev":"3m...",
 "copy":{"records":2,"blobs":2,"bytes":30206,"digest":"hex","collections":["com.opendatingprotocol.profile/self","..."],
         "state":"ok","confirmedAt":1700000000000},
 "memberEmail":true,
 "chat":{"state":"ok","records":231,"digest":"hex","rev":"3m...","syncedAt":1700000000000,"checkedAt":1700000000000,"error":null},
 "sealed":["intimate"],
 "primary":{"reachable":true,"unreachableSince":null,"consecutiveFailures":0,"lastError":null}}
```

`copy.state` says how the last check of the profile copy ended: `ok` (the copy is current), `unconfirmed` (the check worked, but could not tell whether the member's public repository has moved), `failed` (the check failed, also when the home itself answers; `primary.lastError` says why and `primary.consecutiveFailures` how often in a row) or `none` (no copy yet). `copy.confirmedAt` is `last_ok_at`: while the state is not `ok`, the copy is as old as that. A home that answers while the copy fails shows `primary.reachable: true` and `copy.state: "failed"`, and an app should tell its operator when that lasts. The operator sees the same in `takeover-cli.mjs list`.

`primary.unreachableSince` starts at the first failed connection or timeout and ends at any answer of the home (an HTTP error answer or a failed TLS handshake included: something is running there). It ends as soon as the home answers in a sync, even if that sync then fails for another reason, such as more media than the limits allow, a full disk or a picture that never arrives; a connection that fails later in the same sync starts a new outage at that moment. A failure of the PLC directory, or any error that says nothing about the home, neither starts nor ends it. The takeover's own probe uses the same classification. When a member's check meets such a failure, the standby also asks the home's health endpoint. If that gets no answer either, the whole home is down: the outage is recorded for every member who lives there, from the same moment, and nobody else is asked for until the next round. An outage belongs to that home: a member who moved to another one starts anew there. For a takeover the recorded outage counts only while the standby went on seeing the home down: after two hours without a failed connection (the service was stopped, or nothing could be saved because the disk was full) nobody knows whether the home was back in between, so it counts as not recorded and the next failed poll starts it anew.

**A home that asks for fewer requests** (HTTP `429`) is not down. The standby then leaves that home alone for the time it names in `Retry-After` or `RateLimit-Reset` (at least 30 seconds, at most 15 minutes, 5 minutes when it names none), for all its members there. A forced sync or `complete` in that time answers `503 SyncBusy`. Members who were left out are checked first afterwards. One check of an unchanged member takes four requests (five with a chat Space), so a standby that polls every minute reaches the PDS's general limit of 3000 requests per 5 minutes for one address at 120 to 150 members on one home, and earlier while copies change. A higher `ODP_STANDBY_POLL_SECONDS` helps, and the operator of that home can lift the limit for the standby's address ([sign-in limits](../deploy/self-host/README.md#sign-in-limits)).

`chat.state` is `ok` (the chat Space is copied completely, or nobody has written to it yet and `records` is 0; `digest` is computed like `copy.digest` over the chat records), `none` (no chat Space this backup can read: the member has none, or its policy does not name this backup; the home answers both the same), `failed` (the last attempt failed and `error` says why in words with counts, never chat text; `records` and `digest` still describe the last complete copy, which is kept) or `null` (not tried yet). A chat copy replaces the previous one only after a complete read of one revision of the Space: the revision is read before and after the records and a Space that changed meanwhile is read again, three tries at most. A failing chat copy never fails the profile copy, and the profile's `lastError` and the takeover's checks of the copy's age do not look at it. Limits: 50,000 records and 192 MiB of record text per member (past them `chat.state` is `failed`, the old copy stays).

`copy.digest` is the SHA-256 of the sorted lines `collection/rkey sha256(canonicalJson(value))`. The app computes the same over the member's own `listRecords` (`contentDigest` in `app-client.mjs`) and compares: equal means the standby holds exactly what the primary holds.

### 3. Opt-out

1. Remove `rotationKey` from the PLC entry (`removeKey`, signed by the recovery key).
2. Remove `standbyClientId` from the Space policy (member session, `updateSpace`).
3. `POST /enrollments/{did}/remove` with `{}`. The standby refuses with `409 KeyStillInPlc` or `409 StillAllowedReader` until both are true (it checks by reading the PLC entry and by asking the primary for a credential). An identity that was deleted (the PLC directory answers 404 or 410) carries no key any more, so step 1 counts as done. Any other trouble with the directory is `502 PlcUnavailable`: try again later. If the primary is unreachable it removes anyway and records `readerAccess: "unverified-primary-unreachable"`. Then it deletes the copy, blobs, sealed records, and key, and answers:

   ```json
   {"receipt":{"did":"...","removedAt":"2026-11-18T...","standby":"https://...","deleted":{"records":2,"blobs":2,"sealed":1,"bytes":30206},
               "keyRemovedFromPlc":true,"readerAccess":"removed"},
    "signature":"base64url ES256 (IEEE P1363) over the canonical JSON of receipt","kid":"...","verifyWith":"https://.../client-metadata.json"}
   ```

   When the disk refuses to delete the files the answer is `503 DeleteFailed`: the enrollment and the copy are still there, and the app sends the same call again later. The same goes for the acknowledgement of a takeover.

   Verify with the key (matching `kid`) in the `jwks` of the standby's client metadata, using the client ID the app already trusts for this standby (`standbyClientId` from `begin`), not the `verifyWith` value in the receipt (`verifyDeletionReceipt(proof, {standbyClientId, did, standbyPds})`, which also checks the receipt names the DID just removed). Afterwards `GET /enrollments/{did}` returns `404`. The standby keeps only a one-way hash of the DID and a timestamp (a record that an enrollment once existed; it does not block a later one).

A deletion receipt proves the standby deleted its files. It cannot prove it kept no other copy (see [Limits](#limits)).

#### When the app cannot remove a member

The app has closed, or lost its token, and a member asks you to delete their data:

```bash
node takeover-cli.mjs remove <did>          # deletes the copy, the chats, the sealed records and the key of this member
node takeover-cli.mjs remove <did> --force  # also when the app still counts on the backup: only if it is gone for good
```

It runs beside the service. It stops, and says why, while the identity still carries this standby's key (`KeyStillInPlc`), while the app has not confirmed a finished takeover, and when the PLC directory does not answer. An unfinished takeover has to be undone with `abort` first; that works for a deleted identity as well. If the disk refuses, the member stays in `list` as `status=removing` and gets no new copies; run the same command again.

### 4. Switching to another standby

1. `begin` at the new standby (its own delivery key, its own `rotationKey`).
2. One PLC operation signed by the recovery key that **removes the old standby's key and appends the new one** (`addStandbyKey` with `replace`).
3. Policy: replace the old `standbyClientId` with the new one.
4. `complete` at the new standby, then `remove` at the old one (steps 1 and 2 of opt-out are already done by the switch).

The lab does exactly this and checks that the old key and copy are gone while the new standby holds a full copy.

### 5. Takeover

The operator, on the standby host with the service environment:

```text
node takeover-cli.mjs list              # every member: state, age of the copy, failed checks, unfinished takeovers
node takeover-cli.mjs plan <did>        # shows what would happen and the age of the copy; changes nothing
node takeover-cli.mjs run  <did>        # refuses unless the primary is down, was down long enough and the copy is current
node takeover-cli.mjs run  <did> --force            # the primary answers (maybe broken) or was not down long enough
node takeover-cli.mjs run  <did> --accept-old-copy  # the copy was not current when the home went down
node takeover-cli.mjs run  <did> --skip-chats        # hand the account over now, restore the chats with a later run
node takeover-cli.mjs run  <did> --skip-public-repo  # go on although the public repository cannot be restored
node takeover-cli.mjs run  <did> --skip-media <cid>  # go on without this one media file (once for each file)
node takeover-cli.mjs run  <did> --reset-password    # only for skipped chats, when the password was changed since
node takeover-cli.mjs abort <did>       # only if a run stopped before step 4, or the member moved on
```

**Is the primary dead?** `run` and `plan` ask the primary's health endpoint three times, a few seconds apart (`ODP_STANDBY_PROBE_GAP_SECONDS`, default 4). Any HTTP answer, also a 500, means something is running there: alive but maybe broken, and that needs `--force`. A TLS failure counts the same way. Only refused or reset connections, unreachable addresses, names that do not resolve and timeouts count as down. If the PLC directory cannot be read, or the address in the identity is refused, the plan stops with that error: not knowing is never "dead". Without `--force` the standby's own polling must also have recorded the home as down (`primary_down_since`) for at least `ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES` (default 30; a lab sets it low).

**How old is the copy?** `plan` and `run` show when the content last changed, when the copy was last confirmed current, and how many minutes that lies before the home went down. If more than `ODP_STANDBY_MAX_COPY_GAP_MINUTES` (default 15) the copy is old: edits the member made in between may be lost, and `run` refuses until `--accept-old-copy` is given. `--force` does not accept an old copy. A copy whose confirmation time is unknown (no successful poll since an upgrade, while the home was already down) counts as old.

**One run at a time.** `run` and `abort` take an exclusive lock for the member (a small SQLite file `locks/<hash>.lock.sqlite` in the standby's data directory, held by an open transaction for the whole run). A second `run` or `abort` for the same member fails at once with "Another takeover or abort for this member is running" and changes nothing. The operating system drops the lock when the process ends, even when it is killed, so a run that died can be resumed by starting `run` again.

**A resumed run** goes on after the last saved step, with the copy that was put aside when the takeover began. How long the home was down and how old the copy is are not asked again. Before step 4 the old home is: if it answers again, `run` refuses, because the takeover can still be undone completely with `abort`, and going on would move the member away from a working home with an old copy. `--force` goes on anyway. After step 4 the member lives here and the old home is not asked any more. Every resumed run also reads the PLC entry first: if the member has used the recovery key since (another home, or another signing key), it changes nothing and says to use `abort`. After step 4 a changed signing key stops the run too, because this home could not sign for the member with it: the message names the key to put back with the recovery key, and then `run` again finishes.

`--force` is only for a primary that is broken, not dead: step 1 below changes the identity's signing key, which stops the old home's repository verifying against its DID document until `abort` (or the member's key) puts it back. `run` first marks the enrollment as taking over, so the poller stops touching its copy, and works from a private snapshot of the copy.

**Is the copy whole?** Before `run` changes anything outside the standby it reads the whole snapshot back against its checksums and asks this home how large a file may be (`blobUploadLimit`). If something is wrong it stops there and says what: see [A media file that cannot go back](#a-media-file-that-cannot-go-back). Damaged chats need `--skip-chats`. Damaged profile records cannot be used; `abort` ends the takeover, and the standby makes a new copy if the old home comes back.

What `run` does (each step is saved and a failed run resumes where it stopped with `run` again):

1. **Temporary signing key.** The dead home can no longer sign for the identity, so the standby signs a PLC operation with its rotation key that sets the identity's `atproto` signing key to a throwaway key it generates.
2. **Account.** `plan` and `run` first ask this home whether the identity already has an account here, before anything is changed, and refuse if it does (see [An older account at this home](#an-older-account-at-this-home)). Then it signs a service-auth JWT (`createAccount`, audience its own PDS) with the throwaway key, mints one invite with the PDS admin password and creates the account under the **same DID** with a random password and the member's own email from the enrolment (an invented `member-...@` address when the app sent none, or when this home refuses the account made with it, for whatever reason, for instance because another account uses the address: the result then says `memberEmail: "refused"` and the takeover goes on). The account starts deactivated. The handle is the old first label under the standby's domain, cut to the 18 characters a PDS allows; if that is taken, its first 13 characters and a suffix from the DID; and at last `member-` and the end of the DID. `plan` shows all three as `newHandles`.
3. **Public repository.** Imports the stored CAR. If the home refuses it, the run stops: the identity has not moved yet, so it can be run again or aborted. `--skip-public-repo` goes on without it (`restored.publicRepo: false`, `restored.publicRepoSkipped: true`); the public repository is then gone when the app deletes the copy.
4. **Identity.** Asks the new PDS for its recommended credentials and signs a second PLC operation with the rotation key that sets the real signing and key-agreement keys, the standby as the PDS endpoint and the new handle. Existing `rotationKeys` keep their order, so the member's key keeps first rank; the new PDS's own rotation key is appended last, because the PDS refuses to activate without it.
5. **Activation.** `activateAccount`. (A deactivated account cannot create a Space or write a record, on the beta as on the alpha, so the Space is restored after this.)
6. **Space.** Creates the member's `profile` Space with the old app list mapped to this home's app IDs (an app not registered here is reported in `skippedApps`). A Space that an earlier run already made gets the policy of this run first, before a record goes in, so a list of apps that changed between two runs never opens the profile to an app that is not on it. If the standby kept the Space's archive (a STAR file, fetched at every sync with a commit MAC request), it imports the archive in one step with `com.atproto.space.importRepo`, the same call the account-migration lab proves for a same-identity move; if there is no archive, or the import is refused, it falls back to writing the records one by one. Either way it then uploads each blob (CID checked) and checks every record on the new home, writing any that differs or is missing and removing any record that is not in the copy (`restored.removed`). `restored.imported` in the result says which way it went.
7. **Chats.** If the standby held a chat copy, it creates the chat Space (`com.opendatingprotocol.chatSpace`, key `chats`) with a policy that names no app (`publicRead: false`): only the member, signed in through any app, reads it. The apps the profile is shared with are not named, and neither is the enrolling app, which reaches the Space as the member's own session. A backup the member chooses later is added by the member's app. The records go back unchanged (the Space archive first when the standby kept one, then every record is checked, written where it differs or is missing, and removed where it is not in the copy), and the step ends only when the new Space holds exactly the copy: same count, same digest. Otherwise it fails and `run` again resumes at this step; each record is tried three times first. The credentials are handed out after it; if the chat restore keeps failing, `run <did> --skip-chats` hands them out without the chats, see [Skipped chats](#skipped-chats). The result's `chats` also carries `copyRev`, `copySyncedAt` and `copyState` (`failed` if the last refresh of the chat copy had failed), so an old copy is never reported as fresh. A profile copy that fails does not stop the chat copy from being tried. No chat text is logged, only counts (`chats.records`, `chats.imported`, `chats.written`, `chats.removed`). A member without a chat copy gets no chat Space made.
8. **Credentials for the app.** Seals `{did, handle, password, pds}` to the delivery key given at enrollment.

**`abort`** undoes a takeover that stopped before step 4. It decides from the PLC entry as it is now, not from its own notes:

* The identity still lives at the old home and still carries this takeover's temporary signing key: it signs a PLC operation that restores the original signing key (saved in step 1).
* The identity already points at this home: it refuses, and the only way is forward (`run` again).
* The member has moved the identity elsewhere, or changed its signing key, with the recovery key: the PLC entry is left exactly as it is. This also works after step 4, so a rescued member never leaves a private copy behind that no command can delete.

Then it deletes the half-made account, removes the snapshot and returns the enrollment to `active`, so the app can keep it or remove it. It deletes the account only when it is surely its own and was never in use: the password of this run opens it and it was never activated. Otherwise the account stays and the output says so. The output names what was done (`signingKeyRestored`, `account: "deleted" | "kept" | "none"`, `notes`). The member's recovery key can also undo any of these operations for 72 hours.

**A password the member reset** while a takeover was unfinished (the home mails a reset code to their own address, see below) does not open the account for `run` any more. For the account it made itself, `run` then sets its own password back and goes on. That takes away the password the member has just chosen and signs them out, so the output says it, the result carries `passwordReset: true`, and the operator or the app should tell the member; they can reset it again after the takeover. From then on the restore only adds what is missing and never changes or removes a record that is there, because the member may have written it; a Space that is there keeps its policy, so an app the member has taken off the list stays off. Mailed sign-in codes, if the member switched them on, have to be off until the takeover is finished.

#### Skipped chats

After `run <did> --skip-chats` the member is `taken-over` and the app gets the account at once. The result says `chats: {restored: false, skipped: true, records: 0, waiting: 231}`, and the standby's copy is the only place that holds the chats:

* `run <did>` again, at any time, restores them and changes the result to `chats.restored: true`. The member may have used the account since, so this adds only the records that are missing. A record that differs stays as the member has it (`chats.kept`), and so does the policy of a chat Space that exists by now. A chat the member deleted since comes back. If the app or the member changed the password, this needs `--reset-password`, and the app then has to fetch the takeover again.
* `POST .../takeover/ack` answers `409 ChatsNotRestored` and deletes nothing. An app that knows nothing of skipped chats gets this refusal too, and only has to try again later. An app whose member does not want the chats back sends `{"giveUpChats": true}`; the copy and the chats in it are then deleted for good.

#### A media file that cannot go back

A media file is damaged in the copy, or larger than this home takes, or this home refuses it. `run` then stops with `MediaNotUsable` and names each file, the record that uses it, the reason and the command to go on. Usually this happens before anything has changed. It can also happen after step 4, and then the account already lives here: everything done so far is saved.

* Too large: raise `PDS_BLOB_UPLOAD_LIMIT` in this home's `pds.env`, restart the PDS, and start `run` again.
* Refused by this home: start `run` again first, it may have been a short trouble.
* Damaged, and the old home still answers: `abort`. The standby then fetches the file again.
* Otherwise: `run <did> --skip-media <cid>`, once for each file. Only a file named like this is left behind, and a later `run` remembers it. This also frees a takeover that has been stuck since before this version.

A file left behind is taken out of its record, because a home refuses a record that names a file it does not hold. In a list the whole entry goes with it (a picture with its description, a video with its poster); captions go alone. The result names each file and its records in `restored.skippedMedia`, so the app can ask the member to add the picture again. The file and the unchanged record stay in the standby's copy until the app acknowledges the takeover; the output names the path. Save them first if they are still worth something.

#### An older account at this home

A member who once lived on this home, or whose earlier takeover left an account that `abort` kept, still has an account here, usually a deactivated one. A PDS holds one account per identity, so a takeover would have to replace it, and its Spaces may hold chats that exist nowhere else. No command does that on its own: `plan` and `run` answer "This identity already has an account at this home" and change nothing. The way out is by hand:

1. Look at the account: `com.atproto.admin.getAccountInfo` with the PDS admin password shows its handle and since when it is deactivated.
2. Make a backup of this home and check that it can be read. It holds the account's old Spaces.
3. Ask the member, through the app, whether anything from the old account is still missing in the current one.
4. Delete the account with `com.atproto.admin.deleteAccount`. This cannot be undone.
5. Run `plan` again, then `run`.

If `run` says that the home refuses the account although it lists none, only the files of an older account are left. `abort` first, then steps 2 to 5 (`deleteAccount` removes those files as well).

#### The home's own limits

A PDS with its rate limits on lets one account write 5000 points an hour, and a takeover that writes the records one by one spends 2 points on each, so it can restore about 2,500 records an hour (an archive that the home takes in whole does not count). It waits out a limit of up to five minutes. For a longer one it stops with a clear message, everything done so far is saved, and `run` goes on later. With `ODP_PDS_RATE_LIMIT_BYPASS_KEY` in `standby-operator.env` the operator command sends the PDS's bypass key with every call to this home's own PDS, and to no other host, and the limits do not apply.

The app then:

* `GET /enrollments/{did}/takeover` returns `{did, handle, pds, completedAt, sealedCredentials, restored:{records,blobs,imported,removed,publicRepo,skippedMedia?:[{cid,mime,size,records}]}, chats:{restored,records,imported,written,removed,digest,copyRev,copySyncedAt,copyState}, memberEmail:"used"|"refused"|"none", skippedApps, sealedRecords, sealed:{name: sealedObject}}`, plus `chats.skipped` and `chats.waiting` while the chats are not back, and `passwordReset: true` when the takeover had to set the password again. Open `sealedCredentials` with the delivery private key (`fetchTakeover`). Open the sealed records with the app's own key. The status stays `taken-over` until the app acknowledges.
* Signs in at the standby with the new password: full write access again, as the enrolling app.
* **Republishes the member in the new home's directory** (`/v1/invites`, `/v1/admit`, `/v1/profile-directory` against the standby's accounts service, with the app's own eligibility adapter), and re-applies its own Space policy choices. The service restores the policy from `sharedAppIds` but does not know the member's directory choices.
* Re-creates the intimate Space from the opened sealed record, if the app uses one.
* Removes the dead home's PLC key with the recovery key (`removeKey`; the lab does this), and moves the member's handle if it wants another one.
* `POST /enrollments/{did}/takeover/ack` with `{}`. The standby then deletes its working copy and the enrollment (it is now simply the member's home). While the chats were skipped it answers `409 ChatsNotRestored` instead; try again later, or send `{"giveUpChats": true}` to give them up ([Skipped chats](#skipped-chats)).

Every other app finds the profile by resolving the DID: the PLC entry now names the standby. An app must request its Space credential with the client ID registered at the standby home (`https://{standby accounts}/v1/apps/{id}/client-metadata.json`), which is why apps have to be registered at the standby home.

## Chats, and signing in at the new home

A member's chats live in a Space of their own, apart from the profile (`com.opendatingprotocol.chatSpace`, key `chats`; records `com.opendatingprotocol.chat` and `com.opendatingprotocol.chatMessage`). The backup copies it like the profile, with the same rules: only when the member chose this backup, a complete copy or a visible failure (`chat` in the status), removed when the member removes the backup (opt-out also waits until the chat Space no longer names the backup: `409 StillAllowedReader`, "Remove ... from the chat Space policy first"; the receipt's `deleted` then also counts `chatRecords`), and an account without a chat Space is fine. The backup operator can technically read the chats it holds, as the operator of the first home can; there is no end-to-end encryption.

**After a takeover the member can sign in at the new home themselves**, with the email the app gave at enrolment:

1. On the home's own sign-in page (the page that opens when an app asks for permission), choose "Forgot?" and enter the email. The home mails a code that looks like `XXXXX-XXXXX`.
2. Enter the code and choose a password. From then on the member signs in with the email (or handle) and that password.
3. Allow an app. That app can then read and write the member's chats and profile at this home.

Choosing a password ends the sessions the enrolling app opened with the old password, and an app password cannot read or write Spaces, so the app has to ask for permission once through the same sign-in page. `com.atproto.server.requestPasswordReset` and `com.atproto.server.resetPassword` are the same two steps for an app that wants to do them through the API (the lab does).

**The home needs mail settings for this.** In the home's `pds.env`: `PDS_EMAIL_SMTP_URL` (for example `smtps://user:password@smtp.example.org:465/`) and `PDS_EMAIL_FROM_ADDRESS` (the sender, on a domain the mail account may send from). The installers of this repository already set both on a home they install; a home without them cannot mail the code, and a member then has no way to sign in themselves. An account made without an email from the app has an invented address nobody can read, so it signs in only through the enrolling app. Mail settings go on the home that takes the account over, so every standby home needs them, not only the first home.

## Security notes

* The standby cannot silently take an identity: its key ranks below the member's key, so the app can override any standby operation for 72 hours (proved in the lab), and the app should read the PLC log regularly (`standbyOperations`).
* A member, or an app acting for one, can enrol a DID it does not control only as a pending record: `complete` succeeds only when the standby's key is on the PLC entry, which needs a rotation key.
* The standby fetches the primary PDS address from the DID document. It accepts HTTPS to public addresses only, and checks the address at connection time rather than only before it, so neither an internal address nor a name that changes its answer reaches an internal service. Every response from a primary is read with a size cap (16 MiB for JSON, 64 MiB per blob and for the public repository; at most 2000 records and 16 MiB of record data, 100 blobs and 256 MiB of media per member; a host that pages without end or answers too slowly is cut off).
* A member's email address is written to the standby's database wrapped with the same key as the rotation keys (`ODP_STANDBY_KEY_SECRET`), appears in no log, status answer or error message, and is deleted with the enrolment; it is unwrapped only at takeover to create the account, where the new home holds it like any account email. Chat records are kept in the copy folder as plain JSON like the profile records (mode 0600, no chat text in any file name or message), so the disk encryption advised above is what protects them.
* The standby uses `ODP_STANDBY_KEY_SECRET` to wrap its rotation and takeover secrets in the database and the attestation key in `attestation-key.json`. On upgrade it wraps the existing attestation key while preserving the public key. Restore the original `standby.env` with the standby data so the service can open these keys. Give the service its own host user, disk encryption and no shell access for apps.
* The app's bearer token is server-side only, like the partner feed token.
* While skipped chats wait, the standby keeps the password it made for the account, wrapped like its other secrets, because it needs it to restore them. It is deleted with the last step of `run`, or when the app gives the chats up.
* The bypass key for this home's rate limits is read only by the operator command. It goes to the PDS on loopback, never to another host, and into no log or saved state.
* Media bytes are written only after their SHA-256 matches their CID.

## What was proven in the lab

`bash demo/standby-run.sh` (Linux or WSL, Docker): a private PLC, three Spaces PDSs (home A primary, home B standby, home C second standby), the real accounts service on each, the standby service on B and C, three fictional members and three test apps. It opens no public ports and writes nothing to the public PLC directory. It checks, in this order:

1. Three fictional members, each with a profile, listing, photo and a 30 KB MP4, join home A through the real admission flow.
2. **Enrollment.** The app enrols River with home B: the standby key lands on River's PLC entry at rank 3 of 3, below her own key; the first copy holds both records and both blobs and its digest equals the digest the app computes from River's own records; the intimate record is stored sealed and the file on the standby disk holds no readable tag; the video on the standby disk is byte-identical to the original.
3. **Live copy.** An edit written on home A reaches the standby's copy within the polling interval (2 s in the lab) with no notification; a second edit followed by `POST .../sync` is reflected at once; the status call shows last sync time, primary health and that the key is on the PLC entry.
4. **Safety catch.** The operator command refuses to take over while home A answers.
5. **Opt-out.** Removal is refused while the key is on the PLC entry and again while the standby can still read the Space. After the app removes both, the standby deletes the copy (2 records, 2 blobs, checked on its disk), the key is off the PLC document, a signed receipt verifies, and Rowan's profile is still served by her primary.
6. **Switching and the drill.** A standby operation signed by the standby key that rewrites the rotation keys is found in the PLC log and overridden by the member's key (the rogue operation is marked nullified). Ash then moves from B to C in one PLC operation: C holds a full copy, B's key and copy are gone and B returns a verified receipt.
7. **Home A is destroyed for good** (its container, its data volume and its accounts service), and its health check stops answering.
8. **Takeover, with power cuts.** The standby reports `primary.unreachableSince`. The operator runs `plan`, then `run` on B for River. That run is killed three times, each time right after home B has done something and before the command hears of it: after her account is made, after her profile Space is made, and after her chat Space is made. Her sharing list changes in between, so the next run finds a profile Space with a policy that is no longer the right one and sets the right one before any record goes in. Each run goes on where the last one stopped, and the fourth completes. On C the run for Ash is killed right after her account is made and undone with `abort`: her identity has its old signing key again, the half-made account is gone and the enrollment is active. Then a video in her copy is damaged on the disk: the next `run` stops before it changes anything outside the standby and names the file, and a `run` with `--skip-media` takes her over without that video.
9. **Afterwards.** River's PLC entry names home B and the new handle; her key still ranks first and the only key added is the new home's own. All three test apps read her profile, listing, photo and video from home B, including the latest edit. The enrolling app receives its credentials sealed to its key, opens its sealed intimate record, signs in at home B, edits the profile, and all apps read the edit. The app republishes her in home B's directory and the other apps find her there, removes the dead home's key with the recovery key, and acknowledges, after which the standby deletes its working copy. Ash, who had switched to C, is served by home C.

10. **Chats and the way in.** River has a chat Space of 231 records (more than two pages) and gave her email at enrolment; Rowan has a small chat Space; Ash has none and sends no email. The first copy holds River's whole chat Space with the digest of her own listing; the status shows neither her email nor chat text; the standby's database holds her email only wrapped; a new message reaches the copy within the polling interval. Rowan's removal is also refused while the standby can still read her chat Space, and her receipt counts the chat records. After the takeover (the lab's destroyed home drops the connection, so the standby's outage check sees it down) the chat Space is restored on home B with all records unchanged; River's account there has her own email, Ash's the invented one. River asks home B for a reset code, the lab's mail catcher receives it, she chooses a password, signs in, and reads the same 232 chat records; the old password stops working; every app of the profile's sharing list is refused for the chat Space while still reading her profile; an unauthenticated read is refused.

The lab runs in two to four minutes. The mail settings of the lab homes point at a small mail catcher inside the scenario container (`mail.odp.test:2525`). Unit tests for the sealing, digest, key wrapping, CID check, address and size guards and the copy store run with `node --test deploy/standby-service/*.test.mjs`.

## What is not proven

* **Cherishly itself.** Nothing was changed in the app. The contract and `app-client.mjs` are what the app builds against. The app side of the new-home directory republish uses the same endpoints the lab used with its fictional adult-eligibility adapter.
* **The public PLC directory and public hosts.** The lab's PLC is the same software at the commit the lab pins, but the public service adds rate limits and its own operational behaviour. The first real enrollment should be with a throwaway test identity created for the purpose, never a synthetic identity pushed to the public directory.
* **Real TLS, DNS and the real Open Dating home.** The lab terminates TLS with a one-day certificate and a private name server. The production routing (`/v1/standby/*` on the accounts host) has not been exercised on the live home.
* **Automatic failover**, and a primary that comes back after a takeover.
* **Every place where a takeover or an abort can stop, on real homes.** The lab cuts it off in the four places above. The unit tests kill it after every saved step and around every change it makes, in a process of its own, and finish or undo it each time, but against a stand-in for the PDS and the PLC directory. The lock and the checks before a run are unit tested with real processes.
* **The rarer ways out, on real homes:** `--skip-chats` with a later `run`, `--skip-public-repo`, a password the member reset during a takeover, a member who moved the identity with the recovery key during a takeover, an older account at this home, and a home that limits requests (with and without the bypass key). All of them are unit tested against the same stand-in; the lab's homes run without rate limits.
* **Signing in through the home's OAuth page with a real browser, real mail delivery and an app other than the lab's.** The lab does the two steps of the reset through the API of the home, which is what the page calls; the page itself and a real mail account were tried by hand once on the pinned home image, not in the lab.
* **Chat Spaces beyond the limits** (50,000 records, 192 MiB).
* **Large profiles.** Copies are held whole and replaced atomically; media is capped at 64 MiB per blob, and the whole public repository at 64 MiB.
* **Standby-side backup of the standby.** The standby's data directory is itself unbacked-up working state; losing it loses only a copy.

## What the beta changed

These five points were open while the standby lab had only run on the Spaces alpha. Each was measured on the beta on 3 December 2026 by the labs (`demo/standby-run.sh` step 10 and `demo/migration-run.sh` step 10; the beta PDS image is `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93`, version 0.4.6000). Each lab step asserts the answer, so the lab fails if the beta changes it.

1. **The MAC (`Accept-Signature`) and the credential format: stayed.** A record read (`getRecord`), `getLatestCommit` and `getRepo` answer `400 InvalidSpaceMac` without a MAC request (tag `atproto-space-record` or `atproto-space-commit`) and `200` with one; `listRecords`, `listBlobs` and `getBlob` need only the signed credential. The credential, the client attestation and the MAC code in `space-read.mjs` work unchanged on the beta.
2. **A deactivated account and unreferenced blobs: mostly stayed, one change.** A deactivated account still cannot create a Space or write a record (`401 AccountDeactivated`), so the takeover still restores the Space after activation. Changed: it can now upload a blob. A blob that no record of the Space references is neither listed in the Space nor readable through it (checked right away and after 20 seconds; the lab does not wait for the PDS's own clean-up, so it is not shown when such a blob is deleted), so the takeover still uploads each blob right before the record that uses it.
3. **`authorizeSpaceSync` with a client address outside `/v1/apps/{id}/`: accepted.** The standby's client address is `/v1/standby/client-metadata.json` and every sync in the lab runs through it. The Space policy decides, not the path: a client address that is not in the policy is refused (`400`).
4. **`importRepo` for a same-identity move: works, and the takeover now uses it.** The account-migration lab moves an account with the same DID from one beta home to another with `com.atproto.space.importRepo`, and the standby lab does the same from the archive the standby kept: the takeover imports the archive, then checks every record. Writing the records one by one stays as the fallback and the lab runs it too (a copy without an archive). The archive is fetched with `getRepo` and a commit MAC request, and is stored only when the Space's revision is the same before and after the fetch and is never carried over from an earlier sync; the takeover also removes any record that is not in the copy, so an archive that did not match cannot leave extra records behind (the lab puts an old archive with an extra record back before a takeover and checks it is removed).
5. **Validation of third-party record types: changed, but `validate:false` is harmless.** A record whose type the PDS has no definition for is stored when `validate` is left out (the answer says `validationStatus: "unknown"`) or is `false`, and refused with `validate: true` (`Unknown lexicon type`). A type the PDS does know is checked (a malformed `app.bsky.feed.post` is refused). The code keeps writing with `validate:false`; leaving it out would also work.

## Limits

A copy is a copy: deleting it from the standby does not erase a screenshot, an export or a backup somebody else made, and the standby operator can read the profile Space data it holds (profile text, photos and video). That is the reason the intimate record is sealed. The member is told nothing and asked nothing, so the app's privacy notice has to say that a second Open Dating home keeps a copy of the profile as a safeguard, and the app has to offer the opt-out and the choice of another standby in settings.
