# Cherry Seed on one machine

One command starts a runnable [Cherry Seed](../../apps/cherry-seed) on your machine, in Docker: a trimmed
Supabase (db, auth, rest, kong, functions, storage), the app's migrations, and the app itself.
It is for trying and developing Cherry Seed, not a production deployment.

```sh
bash deploy/cherry-seed/up.sh --name "Cherry Seed"   # starts it; the first run builds images and takes minutes
node deploy/cherry-seed/check.mjs --name "Cherry Seed"
bash deploy/cherry-seed/down.sh --name "Cherry Seed" # removes everything of it
```

Needs Docker with Compose, `openssl` and Node 22 or newer. Open the app at the address `up.sh` prints
(`http://localhost:3000` for the first instance).

## A second instance beside the first

```sh
bash deploy/cherry-seed/up.sh --name "Second Seed" --app-id second-seed
```

Each instance is a Compose project `cherry-seed-<slug>` (the slug is the name in lowercase letters, digits and
`-`), so its containers, volumes and networks are its own. The app port (default: the first free one from 3000)
and the API port (from 54321) are chosen free and different from every other instance's; `--port` and
`--api-port` set them.

## What is reachable and what is kept

- Only two ports are published, both on `127.0.0.1`: the app and the API. The database and every other service
  have no published port.
- All services run on an `internal` Docker network with no route out, so none of them can contact a live
  server. The app and the gateway also join one ordinary network, which exists only to publish those two ports.
  The functions get a network for the first minute so they can download their modules, and `up.sh` then
  disconnects it; `check.mjs` verifies both.
- Secrets (database password, JWT secret, the signed API keys) are generated on your machine by `lib.mjs` and kept
  in `${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>/` (directory 0700, `instance.env` 0600) next to the
  instance's lab TLS certificate. Nothing is printed or committed. The API key the browser receives is the
  anon key, a public value by design.
- `down.sh` removes the containers, network and volumes of the instance and its state directory, then fails if
  anything of it is left. Built images stay (`cherry-seed-app`, `cherry-seed-migrate`).
- Sign-ups are confirmed automatically because no mail server is reachable.

The browser and the app's server use one API address, `http://api.<slug>.localhost:<api-port>`. Browsers resolve
`*.localhost` to your machine; inside Docker the gateway answers to the same name and listens on the same port.

## Pinned versions

Every image is pinned by digest and nothing uses `latest`. The Supabase files are trimmed from
[supabase/supabase](https://github.com/supabase/supabase) `docker/` at commit
`4466cc4e456aabd487699e0873b415f7a076478f` (Apache-2.0), the last one that used Kong as the gateway
(Supabase's current default is Envoy): `db/*.sql` and `functions-main/index.ts` are copied unmodified,
`kong.yml` and `kong-entrypoint.sh` are trimmed. The app image is built from `apps/cherry-seed/Dockerfile`
unchanged, with its two base images replaced by digests through Compose `additional_contexts`.

To bump: choose a Supabase commit, copy the same files, update the image tags in the header of
`compose.yaml`, resolve each with `docker buildx imagetools inspect <tag> --format '{{.Manifest.Digest}}'`,
write the digests into `compose.yaml`, and run the three commands above.
