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

## Where signing in with an existing dating account goes

The browser needs the address of your primary home and its shared Space to start a sign-in, and it
takes them from the same setting as the server: `ODP_HOMES` (see `supabase/functions/_shared/homes.ts`),
set on the app the same way as `APP_SUPABASE_URL`. The app reads only the `pdsUrl` and `spaceUri` of the
primary home out of it and hands those two public values to the page; keys and tokens in that setting
never leave the server. Set the same value for the web app and for `odp-bind`. An app exported from this code base has no home built in, so without the setting a sign-in cannot start and the page says
"<app name> cannot open that home yet." A home a member picks from the list is signed in at with its own
address, and needs no setting of its own.

```sh
docker run -p 3000:3000 \
  -e APP_SUPABASE_URL=https://<your-api> -e APP_SUPABASE_PUBLISHABLE_KEY=<publishable key> \
  -e ODP_APP_ID=city-walks -e ODP_APP_NAME="City Walks" \
  -e ODP_HOMES='{"primary":"local","homes":[{"id":"local","name":"Local home","pdsUrl":"https://pds.example.org","handleDomain":"pds.example.org","accountsUrl":"https://accounts.example.org","spaceUri":"at:space/did:plc:<authority>/com.opendatingprotocol.datingSpace/main","appJwk":{...}}]}' \
  cherishly
```

The same `ODP_HOMES` and `ODP_APP_ID` are what the app's `/odp-client-metadata.json` is served from.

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
| `odp-bind` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `ODP_CHERISHLY_APP_JWK`, `ODP_CHERISHLY_FEED_TOKEN`, `ODP_CHERISHLY_WEBHOOK_TOKEN`, `ODP_CHERISHLY_PROFILE_HOMES`, `ODP_HOMES`, `ODP_SPACE_URI`, `ODP_APP_NAME` |
| `odp-managed` | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEYS`), `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `ODP_MANAGED_ENCRYPTION_KEY`, `ODP_SEALING_KEY`, `ODP_CHAT_COPIES_KEY`, `ODP_MANAGED_STAGING_ORIGIN`, `ODP_LAB_MODE`, `ODP_PLC_URL`, `ODP_APP_NAME` |

Chats are also written into both people's own accounts. For that, once a minute, the database calls
`odp-managed`: set `ODP_CHAT_COPIES_KEY` to a random key, store the same key and the function's address
as your database reaches it (`select vault.create_secret('<key>', 'chat_copies_key')`,
`select vault.create_secret('<address>/functions/v1/odp-managed', 'chat_copies_url')`), and schedule it with
`select cron.schedule('chat-copies', '* * * * *', 'select private.run_chat_copies()')`. Without it, copies
are written only right after someone sends, and two people of whom one may have blocked the other in
another app can stay hidden from each other for longer. `ODP_APP_NAME` is the name the functions use when they
tell a member something; without it they say "this app".

No function builds an address from a hosted project's name, so none needed a change to run
outside Supabase's hosting.
