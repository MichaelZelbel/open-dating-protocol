# Self-hosting Cherry Seed

Cherry Seed runs outside Lovable's hosting as a container image plus a database you run yourself
(normally a self-hosted Supabase).

## The image

```sh
docker build -t cherry-seed .
docker run -p 3000:3000 -e APP_SUPABASE_URL=https://<your-api> \
  -e APP_SUPABASE_PUBLISHABLE_KEY=<publishable key> cherry-seed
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
  -e ODP_APP_ORIGIN=https://walks.example.org \
  -e ODP_HOMES='{"primary":"local","homes":[{"id":"local","name":"Local home","pdsUrl":"https://pds.example.org","handleDomain":"pds.example.org","accountsUrl":"https://accounts.example.org","spaceUri":"at:space/did:plc:<authority>/com.opendatingprotocol.datingSpace/main","appJwk":{...}}]}' \
  cherry-seed
```

The same `ODP_HOMES` and `ODP_APP_ID` are what the app's `/odp-client-metadata.json` is served from.

## The app's own address

A member can use one dating account in several apps. Each app keeps a listing of its own there and finds it
by the address it is signed with. Set `ODP_APP_ORIGIN` to the address people open your app at
(`https://walks.example.org`, or `http://127.0.0.1:3000` on your own computer), and set exactly the same
value for the web app and for the edge functions (`odp-bind`, `odp-managed`), which also take calls from
pages opened at this address. Without it your app signs as Cherishly does, and the two get in each
other's way in an account that uses both. An app that ran without it may set it at any time: a listing
your database already links to stays yours, and is signed with the new address when it is next saved. Do
not change the address later without need: listings signed with the old one are then no longer
recognised, and those profiles are off your app until their owners fill them in again.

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

### Who this app is, for its database

The database writes the app's name and address into mails and refusals, and compares the app's id when a
member chooses who may read their intimate tags. It has to be told once, after the migrations, and again
when one of the values changes. The id is the one in `ODP_APP_ID`, the address the one in `ODP_APP_ORIGIN`:

```sql
select public.set_own_app('{"id": "city-walks", "name": "City Walks",
  "site_url": "https://walks.example.org", "support_email": "help@walks.example.org", "mail_outbox": false}');
```

With `"mail_outbox": true` the database keeps the app's mails (a member's report to your support address, a
new like, a match, a message) in `private.mail_outbox` until a mail job of yours has sent them. Leave it `false`
until such a job runs. Then no mail is sent, and you find reports in the table `public.reports` only.
`deploy/cherry-seed` has one (`send-mail.mjs`), and its installer does all of this by itself.

## The edge functions

A self-hosted Supabase functions container serves `supabase/functions/` as it is. Each function
reads its settings from the environment; names only:

| Function | Environment |
| --- | --- |
| `odp-bind` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEYS`), `ODP_APP_ID`, `ODP_APP_NAME`, `ODP_APP_ORIGIN`, `ODP_HOMES`, `ODP_SPACE_URI`, `ODP_APP_JWK`, `ODP_FEED_TOKEN`, `ODP_WEBHOOK_TOKEN`, `ODP_PROFILE_HOMES`, `ODP_SAMPLE_CREATOR`, `ODP_SAMPLE_DID_TEMPLATE`, `ODP_LAB_MODE`, `ODP_PLC_URL` |
| `odp-managed` | `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEYS`), `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEYS`), `ODP_APP_ID`, `ODP_APP_NAME`, `ODP_APP_ORIGIN`, `ODP_HOMES`, `ODP_APP_JWK`, `ODP_WEBHOOK_TOKEN`, `ODP_MANAGED_ENCRYPTION_KEY`, `ODP_SEALING_KEY`, `ODP_CHAT_COPIES_KEY`, `ODP_MANAGED_STAGING_ORIGIN`, `ODP_LAB_MODE`, `ODP_PLC_URL`, `ODP_PUBLIC_API_URL` |

What the less obvious ones are:

- `ODP_APP_ID`: the id your app is registered under at the homes, one lowercase word such as `city-walks`.
  An app made from this code base has no built-in id, so without this setting no profile can be
  saved. It is the same value the web app uses.
- `ODP_APP_NAME`: the name a member reads in a sentence. Without it the functions say "this app".
- `ODP_APP_ORIGIN`: the address your app is served from, for example `https://city-walks.example`.
  Without it the functions answer only for `https://cherishly.love`, and every request from your app
  is refused. The listings your app writes carry it too, so it must be the same value as for the web app.
- `ODP_PUBLIC_API_URL`: the address people reach your API at (`https://<your-api>`). A member's assistant
  gets the link to download the profile there. Set it when `SUPABASE_URL` is an address only the containers
  know; without it the link uses `SUPABASE_URL`.
- `ODP_HOMES`: the same value as for the web app (see above).
- `ODP_APP_JWK`, `ODP_FEED_TOKEN`, `ODP_WEBHOOK_TOKEN`, `ODP_PROFILE_HOMES`: the app's key and its
  tokens at the homes. The older names starting with `ODP_CHERISHLY_` are still read, but use the
  names in the table.
- `ODP_SAMPLE_CREATOR`, `ODP_SAMPLE_DID_TEMPLATE`: only for the fictional sample profiles.
- `ODP_LAB_MODE`, `ODP_PLC_URL`: only for a test setup on one computer, never for an app people use.

A test (`src/self-host-doc.test.ts`) reads the function code and fails when this table and the
settings the code reads do not match.

Chats are also written into both people's own accounts. For that, once a minute, the database calls
`odp-managed`: set `ODP_CHAT_COPIES_KEY` to a random key, store the same key and the function's address
as your database reaches it (`select vault.create_secret('<key>', 'chat_copies_key')`,
`select vault.create_secret('<address>/functions/v1/odp-managed', 'chat_copies_url')`), and schedule it with
`select cron.schedule('chat-copies', '* * * * *', 'select private.run_chat_copies()')`. Without it, copies
are written only right after someone sends, and two people of whom one may have blocked the other in
another app can stay hidden from each other for longer.

No function builds an address from a hosted project's name, so none needed a change to run
outside Supabase's hosting.
