# Self-hosting Cherishly

Cherishly runs outside Lovable's hosting as a container image plus a database you run yourself
(normally a self-hosted Supabase).

## The image

```sh
docker build -t cherishly .
docker run -p 3000:3000 -e APP_SUPABASE_URL=https://<your-api> \
  -e APP_SUPABASE_PUBLISHABLE_KEY=<publishable key> cherishly
```

The image runs the Node server (Nitro's `node-server` preset, chosen only inside the
`Dockerfile`; `bun run build` is unchanged) as the non-root `node` user on `PORT` (default 3000).
It answers `/` for its `HEALTHCHECK`. The image build reads no `.env` (`.dockerignore`). The backend address and its publishable key (both public values, not secrets) are
`APP_SUPABASE_URL` and `APP_SUPABASE_PUBLISHABLE_KEY`, read at run time: one image serves any
instance and nothing is baked in. Every other setting is passed the same way.

## The database

```sh
DATABASE_URL=postgres://… API_PUBLIC_URL=https://<your-api> \
  STORAGE_PUBLIC_URL=https://<your-api>/storage/v1 node scripts/migrate-local.mjs
```

It applies each `db/migrations/*.sql` not yet applied, in file order, each in its own
transaction, and records the file name and checksum in `private.local_migrations`. A second run
applies nothing; an applied file that changed is refused. It refuses `*.supabase.co`, `*.supabase.in` and `*.supabase.com` (including Supabase's pooler)
before connecting: it is for databases you run.
Before the first migration, `STORAGE_PUBLIC_URL` (when set) is stored as the database setting
`app.storage_url` (`alter database … set`), which migrations read to build a profile picture's
public address (migration 0009 fails when it is unset, so `STORAGE_PUBLIC_URL` is required for profile pictures); check it with `show app.storage_url`. Set it to your storage's public base address.
The database needs Supabase's `auth` and `storage` schemas.

## The edge functions

A self-hosted Supabase functions container serves `supabase/functions/` as it is. Each function
reads its settings from the environment; names only:

| Function | Environment |
| --- | --- |
| `odp-bind` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `ODP_CHERISHLY_APP_JWK`, `ODP_CHERISHLY_FEED_TOKEN`, `ODP_CHERISHLY_WEBHOOK_TOKEN`, `ODP_CHERISHLY_PROFILE_HOMES`, `ODP_HOMES`, `ODP_SPACE_URI` |
| `odp-managed` | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEYS`), `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `ODP_MANAGED_ENCRYPTION_KEY`, `ODP_SEALING_KEY`, `ODP_MANAGED_STAGING_ORIGIN`, `ODP_LAB_MODE`, `ODP_PLC_URL` |

No function builds an address from a hosted project's name, so none needed a change to run
outside Supabase's hosting.
