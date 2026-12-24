# Cherry Seed

Cherry Seed is an open sample dating app built on the Open Dating Protocol: nobody swipes. An
account (one person, a couple or a group) makes one profile, another account likes it with a first
message, and when the liked account likes back the two match and can chat.

Each message is also written into the account of both people, so a chat can go along to another app
that follows the protocol. That app may use it only to show it to its owner. Chats are not
end-to-end encrypted: whoever runs the home of an account can technically read them.

It is exported from Cherishly's code (`apps/cherry-seed/EXPORTED_FROM` names the commit it came
from) with Cherishly's closed parts, name and content left out. Do not edit it here: a fix belongs
in Cherishly, and the next export brings it.

## Run it

- `bun install`, then `bun run dev` for the app, `bun run build` and `bun run test` to check it.
- `db/migrations/` is the database and `db/tests/` its tests. `node scripts/migrate-local.mjs`
  applies the migrations to a Postgres database you run (see `docs/self-host.md`).
- Settings, such as the backend address, come from the environment and the preset in
  `src/config/`; no address or key is built into the code.

## License

See the repository's LICENSE file once published.
