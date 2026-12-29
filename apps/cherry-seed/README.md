# Cherry Seed

Cherry Seed is an open sample dating app built on the Open Dating Protocol: nobody swipes. An
account (one person, a couple or a group) makes one profile, another account likes it with a first
message, and when the liked account likes back the two match and can chat.

Each message is also written into the account of both people, so a chat can go along to another app
that follows the protocol. That app may use it only to show it to its owner. Chats are not
end-to-end encrypted: whoever runs the home of an account can technically read them.

It is exported from Cherishly's code (`apps/cherry-seed/EXPORTED_FROM` names the commit it came
from) with Cherishly's closed parts, name and content left out. Found a fault? Open an issue here.
We fix it in the source and export it again.

## Run it

One command starts the whole app on your computer: the database, the sign-in and the pages. You need
Docker with Compose, `openssl` and Node 22 or newer. Run it from the top folder of this repository:

```sh
bash deploy/cherry-seed/up.sh --with-home
```

It prints the address to open, `http://localhost:3000` for the first one, and a certificate file.
Trust that file once in your browser or operating system before you sign up: your browser saves your
profile straight to the small home that runs beside the app, and refuses a home it does not trust. The
first start builds everything and takes some minutes. `bash deploy/cherry-seed/down.sh` removes it
again. All settings are in `deploy/cherry-seed/README.md`.

## Work on the code

In this folder, `apps/cherry-seed`:

- `bun install`, then `bun run dev` for the app, `bun run build` and `bun run test` to check it.
- `db/migrations/` is the database and `db/tests/` its tests. `node scripts/migrate-local.mjs`
  applies the migrations to a Postgres database you run (see `docs/self-host.md`).
- Settings, such as the backend address, come from the environment and the preset in
  `src/config/`; no address or key is built into the code.

## License

Apache License 2.0. The text is in the `LICENSE` file in the top folder of this repository.
