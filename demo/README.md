# Two homes and three apps

Run the fictional Open Dating Protocol demo with Docker Compose, OpenSSL, Node and git on Linux or WSL.

```bash
bash demo/run.sh
```

The apps and homes publish no port; one loopback-only port is open briefly while the module cache is filled. The script creates a Docker network with no outbound access, two Spaces servers with separate databases and keys, two account and directory services, a private identity directory and three Cherry Seed instances. The first run may fetch the pinned images, build the local identity directory and Cherry Seed images, and fill a cache of the functions' modules in `~/.cache/odp-demo/deno` (a cache only; nothing is fetched while the demo runs). Each run removes only its own randomly named containers, networks, volumes and temporary files, and fails if anything of them is left.

| App in the lab | Purpose and look | Home used at sign-up |
| --- | --- | --- |
| Cherry Seed | dating, Cherry Seed look | Open Dating Protocol |
| City Walks | walking, harbour look | Open Dating Protocol |
| World Hangouts | hangouts, meadow look | Open Meet |

Each app is a real Cherry Seed instance from `apps/cherry-seed/` with its own database, auth, storage and functions, its own name, look and app id, and its own key and tokens at both homes. Each has a private network of its own; only its gateway and page are also on the lab network, where the homes reach them by name. The apps' functions run from the module cache on networks with no route out.

One member signs up in each app. The app opens the member's account and profile Space on its home, and the demo writes a fictional profile, listing and test image into it with that account's session, then shares the profile with all three apps. Each app's own functions read the homes' directories and its Browse lists the profiles of the other two apps, including the one that lives on the other home.

The demo checks that all three apps read all three profiles, listings, and photos with their own signed credentials, and that every app's Browse lists the other apps' profiles. It also checks that a read credential cannot write, and that a separate authenticated owner session edits the Cherry Seed member's profile; after the edit all three apps read the new version and the other two apps' databases hold it. When the owner withdraws access from World Hangouts, its directory link disappears, the home refuses to give that app a new read credential and its Browse drops the profile.

The lab runs the real Spaces servers, the real Open Dating Protocol directory service and the real apps' servers. Each home asks the app's own backend whether the signed-in member is an adult who consented. This exercise does not deploy public dating apps or prove a browser sign-in flow, email confirmation, disaster recovery, or expiry of a read credential issued before revocation.

## Opening an instance in a browser

By default `demo/run.sh` is a check: it publishes no port and removes everything when it ends. To look at the apps yourself, keep it running:

```bash
bash demo/run.sh --keep   # runs the whole demo, removes the lab, then starts three apps on one shared home and checks them
bash demo/run.sh --stop   # removes every container, network, volume and temporary file of the kept demo
```

Keeping and stopping a demo on Linux or WSL requires Bash, Python 3.9 or later,
`flock` (util-linux), `realpath` and `stat` (GNU coreutils), and a local Unix-socket Docker
endpoint (the default endpoint or a named context). To run two demos at once, give each a separate state root. They can share the same
`TMPDIR`. Run the two starts in separate terminals.

```bash
XDG_STATE_HOME="$HOME/.local/state/demo-a" bash demo/run.sh --keep
XDG_STATE_HOME="$HOME/.local/state/demo-b" bash demo/run.sh --keep
```

Stop each using the same state root and Docker daemon used to start it. If you changed Docker contexts,
select the original daemon before stopping.

```bash
XDG_STATE_HOME="$HOME/.local/state/demo-a" bash demo/run.sh --stop
XDG_STATE_HOME="$HOME/.local/state/demo-b" bash demo/run.sh --stop
```

The ownership record lives under `odp-demo/` in that state root. Each invocation pins
the selected Unix socket and teardown checks the Docker daemon identity before and after
removing resources. If cleanup fails, select the original daemon and run `--stop` again.

An interrupted earlier launcher may have left
`${XDG_STATE_HOME:-$HOME/.local/state}/odp-demo/docker-connection`, with or without an `owned` file.
The current launcher leaves that path alone. If you confirm it was created by the earlier
launcher (check the affected state root and that its `config` contains the imported demo
context rather than your original Docker configuration), wait for any active launcher using that state root to exit, then move the whole directory to
a private location under a new name before retrying with the original state root and daemon. It may contain Docker TLS material. Preserve the
`run` file so the current launcher can still identify the kept resources.
If an earlier development revision (for example `3f1eda9`) started the demo or left cleanup pending
with a three-field ownership record, run `bash demo/run.sh --stop` from that starting revision with
the original `XDG_STATE_HOME` and Docker daemon before starting a demo on this revision.
To stop a demo started before the state-root record was introduced, select its original Docker
daemon and use the original `TMPDIR` (the default was `/tmp`). Use a state root with no current kept
demo record so `--stop` can find the old temporary marker.

```bash
bash demo/run.sh --stop      # when the old demo used the default TMPDIR
# For a custom temporary directory, substitute the path used to start the old demo:
TMPDIR=/path/to/original/tmp bash demo/run.sh --stop
```

The old marker records the project and scratch path. Recovery checks that the selected Engine
has matching Compose labels and the original configuration or TLS bind mounts for the occupied
projects. If that proof is unavailable, the command leaves the marker and scratch directory in
place. Check the original Docker selection and temporary directory before retrying. If cleanup
starts but cannot finish, repeat the same command with the same Docker selection, `TMPDIR` and
`XDG_STATE_HOME`. Keep the marker and the saved ownership proof in that state root until the retry
succeeds.

The scripted check runs first, unchanged. Its lab homes live only as long as the check, so `--keep` then starts one home (a PDS, a PLC directory and the authority service, serving all three apps) and Cherry Seed, City Walks and World Hangouts on it, each with its own app and API address on a free loopback port. The launcher prints the three app URLs and the shared home URL. Trust the printed `ca.pem` once in the browser. Because the apps share the home, a member who signs up in one app can be found, edited and withdrawn from the other two, and every app's Browse lists the ten fictional samples. `demo/kept-check.mjs` proves both, and that every shipped portrait is served, before `--keep` returns; it can be run again alone while the demo is up.

The samples are `did:web:demo-NN.pds.kept.odp.test` accounts the home loads with `deploy/authority-service/examples.mjs`. Each kept database accepts exactly those ten names through `deploy/cherry-seed/db/lab-samples.sql`, a lab-only file; the production migration, which allows only `pds.opendatingprotocol.com`, is untouched. The kept projects are named after the run (`odp-two-homes-<id>`, `-home`, `-<app>`), so they never collide with a person's own `up.sh` instance.

To check concurrent startup and independent teardown on a local Docker daemon, run
`python3 tests/demo_keep_docker.py` from the checkout root. Add `--late-binds` to inject port collisions
during publication or `--negative` to check when startup gives up. The fault tests use the
`node:22-bookworm` image to supply a competing publisher. Use `--default` to check the scripted
journey and its exit cleanup or `--tcp-readiness` to verify the socket health probe and the separate TCP startup gate for PLC.
Pass `--second-checkout /path/to/checkout` to verify overlap from two clean checkouts
at the same commit. Use `--cancellation` to check that interrupting startup cleans up
even when the cancellation marker cannot be written. On rootless Docker, add `--warm-bind` to
force the before-ready launch's first function-cache publication to encounter an occupied loopback
port and verify that it still reaches the cancellation handshake.

## The chat proof: `bash demo/chats-run.sh`

The proof of the release "chats you keep" (ticket 03). It is `demo/run.sh` with a different scenario (`demo/chats-lab.mjs`): the same lab with no way out to the internet, two Cherry Seed instances (Cherry Seed on the first home, City Walks on the second), a mail catcher (`demo/lab-mail.mjs`, port 2525 in the scenario) to which both homes mail their sign-in codes, and invented people. Everything it makes is removed at the end. It takes about three minutes after the images are built.

```bash
bash demo/chats-run.sh          # the proof; one line per step and per case; non-zero when any case does not pass
bash demo/chats-run.sh --keep   # the proof, then both apps on one shared home to open in a browser; the codes the home mails are on a page on 127.0.0.1
bash demo/chats-run.sh --stop   # removes the kept demo
```

The eight cases are those of the ticket and the protocol draft: a chat goes on in the second app for both people; only one signs in to the second app (text only, nothing of the other person); a block holds in either order; the first app is stopped and an emailed code still opens the chat; one person deletes everything; a couple's chat follows the couple's account; both block each other and nothing connects in the second app; a chat that only says `ended` in one half does not open by itself in the second app but can be read. Case 0 is what the proof itself stands on.

What is real today: the mail catcher; the home's own sign-in by a plain OAuth client with an emailed code and a new password of the person's own (no browser: it calls the page's own endpoints); a chat Space written and read in a member's own account with the narrow permission; the refusals (a write outside the permission, a read without sign-in, a read by the other person, a read by the other app, with a control that the other app does read a Space that names it); the check `assertNamesNothing(value, person)` for any answer or page text; the chat commitment's test vector; two people signing up, liking, matching and chatting in the first app; the app's writer copying each chat into both people's own accounts (read back from the homes, never from the app's database), with the names check; connecting an account the person already has (the home's emailed code, then the app's own connect); marking a chat blocked in the blocker's account; the second app bringing a person's earlier chats in (`bringIn` does what the app's page does: `my_chat_reading`, the person's own chat Space read with their own sign-in at the home, `bring_chats`, `connect_my_chats`, `bring_chat_messages`), opening a chat only when both are there, reading it only otherwise, keeping blocked and ended chats apart; stopping the first app. In the lab the app's own login is confirmed at once, so only the home mails a code.

Leaving and deleting everything (Cherishly issue 333, cases 5 and 6) are real too: `leave` and `deleteEverything` follow the app's own order (`leave-look`, `hold_my_chat_copies`, `retire`, `delete_my_account`; `leave_cherishly`), with the person's own sign-in at the home. A step that cannot run still counts as failed, never as skipped.

`ODP_DEMO_KEEP_ANYWAY=1 bash demo/chats-run.sh --keep` keeps the apps for a look even though the proof does not pass yet; the run still ends non-zero.

A script that tests the lab from outside addresses the kept instances like `demo/kept-check.mjs` does: `<state dir>/cherry-seed/<slug>/instance.env` (read with `readInstance` from `deploy/cherry-seed/lib.mjs`) holds each app's `CS_API_URL`, `CS_APP_URL`, `ANON_KEY`, `SERVICE_ROLE_KEY` and `CS_WEBHOOK_TOKEN`; the database is `docker exec <project>-<slug>-db-1 psql -U supabase_admin -d postgres`; the home is `https://pds.kept.localhost:<port>` with the lab's `ca.pem`. Inside the lab the scenario uses `https://supabase-<slug>.odp.test:8443`, `https://pds-<a|b>.odp.test` and `https://accounts-<a|b>.odp.test`.

## A browser walk: `node demo/chats-walk.mjs`

The kept chat lab has ONE https edge (`demo/lab-edge.mjs`), so a real browser can use it like the public internet, with no ports in any address:

- the apps' pages are `https://cherry-seed.odp.lab` and `https://city-walks.odp.lab` (not `.test`: a home refuses an app whose address ends in `.test`, `.local`, `.localhost`, `.invalid` or `.example`), their API `https://api.<app>.odp.test`, the home `https://pds.kept.odp.test` (and `accounts.kept.odp.test`), the mail page `https://mail.odp.test`, the sheet `https://start.odp.test`, and `https://plc.directory`, which the apps' browser code asks for a person's identity and which the edge answers from the lab's own directory;
- inside the lab the same names are network aliases of the edge; outside it listens on one port (`ODP_DEMO_EDGE_BIND`, default 127.0.0.1; "try it" mode uses the Tailscale address) and a browser maps the names to it with `--host-resolver-rules` and trusts only the lab certificate's key with `--ignore-certificate-errors-spki-list=<hash>`. Nothing is installed or trusted on the PC. `bash demo/chats-run.sh --prepare` prints that command for Windows;
- the page's server serves https itself (`NITRO_SSL_CERT/KEY`), because it builds its own address from the request and ignores `x-forwarded-proto`, so its client document would otherwise say `http://`;
- the apps learn the home from `ODP_HOMES` (Cherishly PR 343).

`ODP_DEMO_KEEP_ONLY=1 bash demo/chats-run.sh --keep` skips the proof and starts only the kept lab (about 3 minutes). With the kept lab running, `demo/chats-walk.mjs [pictures dir]` walks it with a headless Chromium by clicking and typing only, on the machine that runs the lab (`NODE_EXTRA_CA_CERTS=<work>/tls/ca.pem`): a) two people chat in Cherry Seed, b) one signs in to City Walks with the account they have (two emailed codes, a password of their own at the home, allow), c) the chat is there to read, without a name, d) the other signs in too and both write, e) a block holds, g) a member leaves Cherry Seed and gets into City Walks with the emailed codes, h) the three chats made for the owner, walked as his sheet says, f) Cherry Seed is stopped and the chat is still readable. Every step takes a picture at 390 x 844 and at 1280 x 800 and lists what the browser's console and network reported. `ODP_WALK_STEPS=g1,h1` runs only those steps. It needs `playwright-core` and a Chromium (`ODP_WALK_PLAYWRIGHT` if it is not installed beside the repository, `ODP_WALK_CHROMIUM` if playwright's own browser is not installed).

The apps' own logins mail their codes to the same mail page as the home (`kept-instance-mail.yaml`; the rate limits are raised there, a person trying it by hand asks for codes more than once a minute from one address).

### The owner's test: five minutes, only looking and writing

The lab is started on the server, the people are made ready on the owner's Windows PC, and he opens one step at a time:

```
# on the server (clone of this branch; the lab keeps its folder under ~/.odp-try/work, restarts its containers by itself, and
# is reachable only on the private address; it writes ~/.odp-try/lab.json: edge address, certificate key hash, sheet folder)
ODP_DEMO_KEEP_ONLY=1 ODP_DEMO_EDGE_BIND=<tailscale address> bash demo/chats-run.sh --keep

# on the owner's PC, in this folder (node, ssh to the server, Chrome and playwright-core are all it needs); the scripts learn which
# machine runs the lab from ODP_TRY_SERVER (an ssh name), or --server / -Server
$env:ODP_TRY_SERVER = '<ssh name of the lab machine>'
node demo/try-prepare.mjs                  # makes the people (bash demo/chats-run.sh --prepare over ssh), signs each in with a HEADLESS Chrome
                                           # of their own under .try\profiles\<Name> (git-ignored, no window opens), then checks each page by text
powershell -File demo\try-open.ps1 -Step 1  # Lena (left, the sheet beside her chat) and Pim (right), each on their open chat
powershell -File demo\try-open.ps1 -Step 2  # Rosa on her read-only chat
powershell -File demo\try-open.ps1 -Step 3  # Tara and Uwe on Browse
powershell -File demo\try-open.ps1 -Step 4  # Nora on the sign-in, and the mail page (optional: the sign-in by hand)
powershell -File demo\try-open.ps1 -Close   # closes these windows and removes .try
powershell -File demo\try-open.ps1 -Step 1 -Pictures <folder>   # a test without windows: each window's first page by a headless Chrome, with a picture
node demo/try-prepare.mjs --check          # later: are they all still signed in?   (--write-test: and can Lena and Pim still write?)
```

The sheet (simple German, one short page) is the fourth tab beside Lena's chat, or `https://start.odp.test`. A Chrome of its own is started with `--user-data-dir`, `--host-resolver-rules` and `--ignore-certificate-errors-spki-list`; nothing is installed or trusted on the PC. How long the sign-ins last: the apps' own login keeps a session by refresh token (its access token is renewed each hour while a page is open), and the home keeps the permission for the apps for two weeks, or for months when "Remember this account on this device" is ticked (the preparing script ticks it). When one runs out, the person's page shows the sign-in again and `try-prepare.mjs` makes everyone again (about five minutes).

`bash demo/chats-run.sh --prepare` is the part that runs on the server: it makes four chats in Cherry Seed (one that goes on, one that can only be read, one that was blocked, and Nora's for a sign-in by hand) and writes the sheet and `people.json` to `https://start.odp.test`.

The apps' once-a-minute job (`copy-chats`, which also reads the chats of accounts the app made: `claim_chat_reading`) is run in the kept lab by its https edge (`lab-edge.mjs`, `EDGE_JOBS`), because the lab has no database scheduler; the edge restarts with the lab. Right after an account is connected the app reads its chats; until that is done the profile is hidden (the proof checks this in case 3 and 7 through `assertKeptApart`: before any chat was read, neither finds the other in Browse and a like is refused, and the walk's step e does the same in a browser before anybody opens Chats). Chats then says that it is looking for earlier chats and loads them by itself.
