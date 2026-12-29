# Cherry Seed on one machine

One command starts a runnable [Cherry Seed](../../apps/cherry-seed) on your machine, in Docker: a trimmed
Supabase (db, auth, rest, kong, functions, storage), the app's migrations, and the app itself.
It is for trying and developing Cherry Seed. A production server is set up by [`install-cherry-seed.sh`](../self-host/README.md#cherry-seed), which reuses this directory; instances it makes keep their state under `/var/lib/cherry-seed/<slug>`, not where `down.sh` looks by default (see the Remove steps there).

```sh
bash deploy/cherry-seed/up.sh --with-home --name "Cherry Seed"   # starts it; the first run builds images and takes minutes
node deploy/cherry-seed/check.mjs --name "Cherry Seed"           # checks that it works
bash deploy/cherry-seed/down.sh --name "Cherry Seed"             # removes everything of it
```

Then, before you sign up in the app:

1. **Trust the instance's certificate once**, in your browser or your operating system. `up.sh` prints where the file is.
   Your browser saves a profile straight to the local home, and it refuses to talk to a home whose certificate it does not
   trust. The file belongs to this one instance and lasts 30 days.
2. **Open the app** at the address `up.sh` prints (`http://localhost:3000` for the first instance).

`--with-home` starts a small home beside the app. Members' profiles live in a home, so without one people can sign up and
look around, but nobody can save a profile. Leave it out only when you do not need profiles.

Needs **Linux or WSL** (Windows Subsystem for Linux; Git Bash on Windows does not work), **bash 4.4 or newer**, Docker
with Compose, `openssl` and Node 22 or newer. `up.sh` and `down.sh` stop at the first line with one plain sentence when
the shell is too old or the system is Windows.

`down.sh` without `--keep-data` deletes the instance with its database, its files and its secrets, and does not ask.
To stop an instance and keep its data, run `down.sh --name NAME --keep-data`; `up.sh` with the same name starts it again.

**Starting it again.** After a reboot, or after the containers were stopped some other way (`docker stop`, `docker compose
stop`), run the same `up.sh --name NAME` command again: it brings the stopped instance back with its data and its
settings, and it makes the lab certificate again if that has less than 7 days left. A failed start prints the last log
lines of the services that failed (secrets hidden) before it removes the containers; the data stays.

An app that `deploy/self-host/install-cherry-seed.sh` installed on a server (it has a service
`/etc/systemd/system/cherry-seed-<slug>.service`, and real members) uses the same project name and the same default name. `up.sh`
and `down.sh` refuse to touch it and say so, unless you add `--force-installed`. The Remove steps in the
[self-host guide](../self-host/README.md#cherry-seed) delete that service file first, so they keep working.

## Settings

Settings are flags of `up.sh`, fixed when the instance is first made (to change one, `down.sh` and start again). The
three ports are the exception: when a port is taken, `up.sh` names the flag to use, and giving `--port`, `--api-port` or
`--home-port` for an instance that already exists (and is stopped) changes its saved ports and the addresses that follow
from them. Members' sessions of the old address end; a local home keeps the accounts it made under the old home port, so
for an instance with a home choose the home port before the first start if you can.

| Flag | Meaning |
| --- | --- |
| `--name NAME` | the instance and the app's displayed name (default "Cherry Seed") |
| `--app-id ID` | the id the app has at its home (default: the name as a slug) |
| `--port`, `--api-port`, `--home-port` | the app's, the API's and (with a home) the home's loopback ports (default: the first free ones from 3000, 54321 and 9443) |
| `--look ID` | the app's look preset: `cherry-seed` (default), `harbour` or `meadow` |
| `--with-home` | also start a local home (below); without it nobody can save a profile |
| `--no-email-confirm` | sign-ups are confirmed at once; already the only mode, since no mail server is reachable |

The app has no setting for a purpose, so there is no flag for one. `down.sh --keep-data` removes the containers and
network but keeps the volumes and the state directory, so `up.sh --name NAME` brings the same data back.

## A second instance beside the first

```sh
bash deploy/cherry-seed/up.sh --with-home --name "Second Seed" --app-id second-seed
```

Each instance is a Compose project `cherry-seed-<slug>` (the slug is the name in lowercase letters, digits and
`-`), so its containers, volumes and networks are its own. The app port (default: the first free one from 3000)
and the API port (from 54321) are chosen free and different from every other instance's; `--port`,
`--api-port` and `--home-port` set them.

## The local home

`--with-home` also starts a small Open Dating home on the same private network: a PDS and its PLC directory
(the images and the PLC build the two-home demo uses), and a `home` container that answers for
`pds.<slug>.localhost` and `accounts.<slug>.localhost` over the instance's lab certificate, runs the
[authority service](../authority-service) for this one app, and loads three fictional example profiles into the
PDS. The app's functions are given that home as their primary home, so members' profiles live in the home and
never in the app's database; `check.mjs` reads the examples back from the PDS (without changing them) and looks for them in the database.
The names resolve to your own machine only (`*.localhost`) and to the instance's private network; nothing reaches a
live home or `accounts.opendatingprotocol.com`. Members' handles end in `.pds.<slug>.odp.test`, because atproto refuses `.localhost` for handles. The examples are in the home only; they are not published to the
app's directory, which members do through their own sign-in. An instance made without `--with-home` stays
without a home; remove it with `down.sh` first to add one.

`home.mjs` has a lab-only mode for the kept demo (`demo/run.sh --keep`, see `demo/README.md`): with `CS_PARTNERS_FILE` the
home serves every app in that file, and with `CS_SAMPLE_HOST` it loads the ten fictional samples as `did:web` accounts
under that host instead of the three example profiles. `up.sh` sets neither.

`check.mjs` also walks the app's journey through the instance's API with two test accounts (sign-up and sign-in, a
profile each read back, Browse, like, match, chat) and deletes them. With a local home, the check also opens each
member's authenticated `owner-session`, has the app's server write the profile in the member's own Space on the home
PDS, as it does for the app's page, and reads it back to compare the display name.

If an owner-session request fails, its failure line shows UTC time, HTTP status (or `unavailable`), a fixed response
signature and the request ID. When matching events agree, the line identifies whether Kong generated the response, the functions
dispatcher failed, or the managed worker returned it. `upstream of Kong` means Kong proxied the response but
the functions events do not establish which component produced it. `unknown` means the Kong evidence is missing,
ambiguous, incomplete, or disagrees with the HTTP status. Missing events are marked `evidence-unavailable`.
Failed container lookups, interrupted log reads, and more than 16 matching records from a service can leave that
service marked `collection-incomplete`. The check retries recoverable reads within its two-second budget and
shows retained records. Kong attribution requires complete Kong evidence. Worker and dispatcher attribution
also require complete functions evidence. The line omits credentials, authorization headers, and profile payloads.

Start the instance with the `up.sh --with-home` command above from this revision to enable both service events.
To refresh an older local instance while retaining its data, run `down.sh --keep-data` with the same `--name`, then
start it again with the command above. A lab certificate that has expired (or has less than 7 days left) is made again
by the next `up.sh`, which keeps the saved settings and volumes; trust the new CA if you browse the home.

### Browsing the home

The home is published on `127.0.0.1:<home port>` (9443, or the next free port; `CS_HOME_PORT` in the instance's
`instance.env`), so a browser opens `https://pds.<slug>.localhost:<home port>` and
`https://accounts.<slug>.localhost:<home port>`. They present the instance's lab certificate, so trust its CA once, in the
browser or the operating system: `${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>/tls/ca.pem` (a 30-day CA
made for this instance whose key is deleted at once). Each instance gets its own
home port, an unprivileged one, so rootless Docker works. An instance
made before this change keeps its old certificate and names: remove it with `down.sh` and start it again.

The home's PDS is the stock pinned image plus one patch (`deploy/pds-patched/`): it fetches an app's client metadata on every credential request, so an app removed from the partners file is refused at once rather than when the PDS's one-hour cache expires. `up.sh` builds it as `odp-pds-lab:<12 hex digits of the sha256 of its Dockerfile and patch>`, the tag written in `compose.yaml`. When the base digest moves, re-check `patch-pds.mjs`.

## What is reachable and what is kept

- Only two ports are published, both on `127.0.0.1`: the app and the API; with `--with-home` also `127.0.0.1:<home port>`
  for the home. The database and every other service have no published port.
- All services run on an `internal` Docker network with no route out. The app and the gateway also join one
  ordinary network, which exists only to publish those ports, and that network has a route out. The functions get a
  second network for the first minute so they can download their modules, and `up.sh` then disconnects it; `check.mjs`
  verifies both. So a live server is not unreachable from the instance: the app's password-leak check sends the first
  five characters of the SHA-1 hash of a new password (never the password) to `api.pwnedpasswords.com`, and the app and
  the gateway are able to reach other addresses. Nothing of a member's profile is sent anywhere, and the local home never
  contacts a live home or `accounts.opendatingprotocol.com`.
- Secrets (database password, JWT secret, the signed API keys) are generated on your machine by `lib.mjs` and kept
  in `${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>/` (directory 0700, `instance.env` 0600) next to the
  instance's lab TLS certificate (a one-use CA signs it; the CA key is deleted at once). Nothing is printed or committed. The API key the browser receives is the
  anon key, a public value by design.
- `down.sh` removes the containers, network and volumes of the instance and its state directory, then fails if
  anything of it is left. Built images stay (`cherry-seed-app`, `cherry-seed-migrate`).
- Sign-ups are confirmed automatically because no mail server is configured.

The browser and the app's server use one API address, `http://api.<slug>.localhost:<api-port>`. Browsers resolve
`*.localhost` to your machine; inside Docker the gateway answers to the same name and listens on the same port.

## On a server (`compose.production.yaml`)

`deploy/self-host/install-cherry-seed.sh` lays `compose.production.yaml` over `compose.yaml`. It differs in these ways:

- **Mail.** GoTrue sends sign-up and reset mail through the operator's mail account. `compose.yaml` sets
  `GOTRUE_MAILER_URLPATHS_*` to `/auth/v1/verify`, because that is where the gateway (`kong.yml`) serves the link; without
  it GoTrue mails `<API address>/verify` and every link ends in a 404. After the link, the person is sent to the page the
  app asked for (the allow list holds the app's address; GoTrue accepts every path on that host) or, for any other
  address, to the start page. `mail-links.test.mjs` keeps the mailed path and the gateway's routes in step.
- **The app's own mails.** A new like, a match, a message and, most important, a member's report are mails of the app, not of
  GoTrue. The database keeps each one in an outbox, and the `mail` service (`send-mail.mjs`) sends it through the same mail
  account. A mail that fails is tried again for 14 days. Reports go to the contact address the installer asked for, which pages and
  mails also show to members. To see what is waiting: `select id, attempts, last_error from private.mail_outbox`.
- **Mail limit.** GoTrue counts all mail of the app (confirmations, resets, sign-in codes) in one bucket per hour. Its default
  of 30 would block all of them after about 30 sign-ups. The production file sets 100 (`GOTRUE_RATE_LIMIT_EMAIL_SENT`); to change it, add
  `CS_RATE_LIMIT_EMAIL_SENT='300'` to the instance's `instance.env` and restart the service. Keep it under your mail provider's own limit.
- **Sign-in guessing.** GoTrue limits sign-in, reset and code requests per visitor address (about 30 sign-in attempts in
  a few minutes per address), using the header named in `GOTRUE_RATE_LIMIT_HEADER`. The path is browser, Caddy, Kong,
  GoTrue. Caddy replaces any `X-Forwarded-For` the visitor sent with the address it saw; Kong reads the visitor from that
  header (it trusts it from every peer, which is safe because its published port is bound to `127.0.0.1` and only Caddy on the
  server reaches it) and passes it to GoTrue as `X-Real-IP`, which Kong always sets itself. GoTrue is set to use `X-Real-IP`, so a
  visitor can neither choose their own address nor be counted together with all the others. This rests on Caddy
  in front (the installer sets that up); an instance whose Kong port is reachable by others must not use this file.
- **Restart and logs.** Every long-running container has `restart: unless-stopped` (a crashed one starts again, and one
  the systemd service stopped on purpose stays stopped until the service starts it), and keeps at most 3 log files of
  10 MB. The one-shot migrator does not restart.

## Pinned versions

Every image is pinned by digest or built here from pinned sources, and nothing uses `latest`. The Supabase files are trimmed from
[supabase/supabase](https://github.com/supabase/supabase) `docker/` at commit
`4466cc4e456aabd487699e0873b415f7a076478f` (Apache-2.0), the last one that used Kong as the gateway
(Supabase's current default is Envoy). The files in `db/*.sql` are copied unmodified.
`kong.yml` and `kong-entrypoint.sh` are trimmed, and the gateway and `functions-main/index.ts` add request
correlation for the standalone local-home check. The app image is built from `app-image/Dockerfile`, which is
`apps/cherry-seed/Dockerfile` with one added line that puts the fictional portraits in `app-image/portraits/`
into the app's `public/images/people/` before the build (the exported app itself is not changed), and its
two base images are replaced by digests through Compose `additional_contexts`.

To bump: choose a Supabase commit, copy the same files, reapply the gateway and dispatcher adaptations, update the image tags in the header of
`compose.yaml`, resolve each with `docker buildx imagetools inspect <tag> --format '{{.Manifest.Digest}}'`,
write the digests into `compose.yaml`, and run the standalone smoke check and teardown above. From a checkout
with the pin changes committed, run `node deploy/cherry-seed/managed-check.runtime.mjs`. This starts and removes
a disposable local-home project and runs the documented check against controlled worker, dispatcher, and gateway
failures. It also probes requests that should produce no diagnostic events.

If the Kong attribution assertion fails, the fixture prints the redacted formatted FAIL line if present and
explicitly reports when it is absent. It also prints the first field that failed to match. With a valid request
ID, the report lists that request's timestamped Kong events or says they are absent. Without a valid request ID,
it reports that Kong events are unavailable. The in-window collector status is reported for Kong and functions.

- `complete` means a log read completed within the window, even if it found no matching events.
- `container missing` means the service lookup succeeded and found no container.
- `incomplete` means the lookup failed or was ambiguous, the log read did not complete successfully within the
  window, or the collector reached its matching-record limit and dropped events.
- `unavailable` means the fixture had no recognized collector status for that service and request ID.

The fixture prints its instance name and scratch directory before startup. If you cancel it with Ctrl-C or
teardown fails, wait for the fixture command to exit, then use those two printed values from the original checkout:

```sh
name='<printed fixture instance name>'
scratch='<printed fixture scratch directory>'
XDG_STATE_HOME="$scratch/state" bash deploy/cherry-seed/down.sh --name "$name"
git worktree remove --force "$scratch/checkout"  # if still listed by git worktree list
rm -rf -- "$scratch"
```

The PDS base digest lives in `deploy/pds-patched/Dockerfile`; bump it there, re-check `patch-pds.mjs`, then write the new tag printed by `deploy/pds-patched/build.sh` into the `&pds-image` line of `compose.yaml`.
