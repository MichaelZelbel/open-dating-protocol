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
