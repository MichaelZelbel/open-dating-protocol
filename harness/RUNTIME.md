# How to run Open Dating Protocol in a checkout

For every agent of the factory. The checks to run are in `harness/END-TO-END.md`; the project's own
guides are `README.md`, `spec/PROTOCOL.md` and the `README.md` beside each part.

## Install

Nothing is installed up front: there is no root `package.json`. Each node part brings its own
(`deploy/authority-service`), and `harness/checks.sh` installs what it needs with `npm ci` and a throwaway
Python virtual environment for `jsonschema`. Never run `npm install` (it would change a lockfile).

## The checks and tests

`python harness/ci.py` runs `harness/checks.sh static` and `harness/checks.sh unit`, the same checks as
`.github/workflows/check.yml`:

- `static`: `bash -n` and `--help` checks of every installer, `py_compile` and `node --check` of the
  scripts, `tests/check-compose.sh`, `tests/check-home-ports.sh`, `install/install-pds.sh --verify-source`
  (this downloads one file from GitHub and checks its hash), the JSON parse of the specs and Lexicons,
  the AT Protocol Lexicon build (`npx @atproto/lex@0.4.8`, from the npm registry),
  `tests/check-space-lexicon.py`, and, once `apps/cherry-seed/` exists, Cherry Seed's build.
- `unit`: the node tests of the authority service, the standby home and the account migration tool, and the
  Python unit tests in `tests/`. It ends with `Tests  N passed`.

Both need network access to GitHub and the npm and Python package registries (nothing else), and Docker is
not needed for them. One node test (`deploy/standby-service/seal.test.mjs`) talks to loopback, so run the
checks inside the factory's own network, as a lap does (outside it the host firewall drops the account's
loopback traffic and that test times out). Save the whole output in `$ARTIFACTS_DIR` (or a temporary folder when that is not set).

## Start the app

**Cherry Seed does not exist yet.** It will arrive under `apps/cherry-seed/` as an export Mission Control
carries over, with its start script `deploy/cherry-seed/dev.sh`. Until that script exists, **there is no
app to start, and the app check reports INCOMPLETE** with that reason. It never invents a user interface,
never calls a made-up page a pass, and never builds a stand-in app to have something to click.

Until then, the only things that actually run are the two parts the repository ships:

- **The authority service** (`deploy/authority-service/server.mjs`), checked by its node tests (the
  `unit` rung) and by `deploy/authority-service/health.sh` where a script needs it.
- **The two-homes demo**, `bash demo/run.sh`: it starts two lab homes, a lab directory and three real
  Cherry Seed instances (each with its own backend) in Docker Compose on internal networks, runs the fictional discovery, editing and
  revocation scenario, and tears everything down. It takes a few minutes the first time (images are
  pulled and built, and the functions' module cache is filled from the network), and ends with the scenario's own result. `demo/migration-run.sh` and
  `demo/standby-run.sh` do the same for account migration and standby homes. They need Docker with
  `docker compose`, `openssl` and network access to pull the images the first time.

**Once `deploy/cherry-seed/dev.sh` exists**, start the app as:

```bash
bash deploy/cherry-seed/dev.sh "$PORT"
```

Pick a free port (never a fixed one: several checkouts may run at once). The app is ready when
`http://127.0.0.1:$PORT/` answers 200 and the page shows the instance's name ("Cherry Seed" unless the
instance is configured with its own). It runs against its own demo homes on an internal Docker network, as
`demo/run.sh` does. Stop what you started (the process or the Compose project you started, nothing else)
when you are done.

## Docker on this machine

The factory account runs Docker **rootless** (`DOCKER_HOST=unix:///run/user/1001/docker.sock`, already set
in the factory's environment). In rootless Docker the account's own user is root inside a container. The
demo scripts handle that (`run_user` in `demo/run.sh`, `demo/migration-run.sh`, `demo/standby-run.sh`):
found 2026-11-24, they used to start the scenario container as the host's numeric user id, which in
rootless Docker is a stranger that cannot read the throwaway TLS key (`EACCES` on `/demo-tls/key.pem`).
Do not undo that, and do not chmod the key world-readable instead.

## What never to do on this machine

Never contact `pds.opendatingprotocol.com`, `accounts.opendatingprotocol.com`, Cherishly's site or
database, or any other real server, and never register an account, a client or a domain. Never publish or
tag anything, never change `.github/`, and never push to a repository other than the one being built.
Never print or commit a secret: the demo makes its own throwaway values at run time.
