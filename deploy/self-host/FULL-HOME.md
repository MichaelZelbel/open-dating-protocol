# Complete independent ODP home

For people who want to run their own node. You need a **fresh server running Ubuntu 24.04** (the installer also has a Debian 12 path, but only Ubuntu 24.04 has been run end to end), a domain you control, a mail account for sending, and the dating app whose adult check your home will trust. You do not install anything else first: the command below installs Docker, Node 24, Caddy and every other tool it needs, then the home itself.

It installs one pinned AT Protocol PDS on the Spaces public beta, a private ODP dating Space authority, a neutral invite/admission/change-feed service, an HTTPS proxy with account-handle certificates, 16 MiB private media, five-minute health checks and automatic restarts, daily consistent local backups, and an optional command for ten fictional example identities. It does not create a second independent home or an off-host backup destination. The pinned Spaces implementation is the public beta: Bluesky has set no date for leaving the beta, and the data in a space is access-controlled, not end-to-end encrypted.

## The path: server, DNS, one command, answers

1. **Get a fresh server** with a public IPv4 address and ports 80 and 443 open to the internet. An existing web server on 80/443 makes the installer stop; use a dedicated machine.
2. **Point DNS at it**, three A records: `pds.example.org`, `*.pds.example.org` (the wildcard; account handles live under it) and `accounts.example.org`. The installer checks these and tells you exactly which one is missing, so you can also do this while it waits.
3. **Run one command** as root, from a copy of this repository (if `git` is missing, run `sudo apt-get install -y git` or download the repository archive from GitHub; the installer itself installs git for later runs):

   ```sh
   git clone https://github.com/MichaelZelbel/open-dating-protocol.git
   sudo bash open-dating-protocol/deploy/self-host/install-home.sh
   ```

4. **Answer the questions.** It asks for the two DNS names, the name members see, a contact email, the sender address, the SMTP server, user and password, and the dating app's id, web address and age-check address. Everything else it creates itself: the PDS, admin and signing secrets, the authority password, and, unless you supply one, the shared key your dating app must accept.

Before installing the home it checks everything that lives outside the server, and lists every problem at once:

- **DNS**: each of the three names must resolve to this server.
- **Mail**: it connects to the SMTP server and signs in (it sends nothing). It also warns when the sender domain has no SPF record. It cannot prove delivery to a real inbox: send one real password reset before announcing the home.
- **Dating app**: its address must resolve, and its HTTPS age-check endpoint must answer, and must reject a made-up login token (HTTP 401 or 403). It cannot prove the endpoint accepts a real user or that the app already has the shared key; that is the app's own setup.

When something is missing it prints `MISSING` lines naming the record, mail setting or address to fix, then waits; press Enter to check again. Your answers are saved to `/root/odp-home.env` (mode 600; or back into the settings file you named), so rerunning the same command continues where it stopped and is safe at any time: installed tools, secrets and the running home are reused, never replaced.

### The recovery key

The home's account identities sit on the public PLC registry, and the recovery key is the only thing that can take them back if the server is lost or attacked, so its **private half must not live on the server**. The installer's default: it creates the key, shows it **once** on your terminal (it writes it to `/dev/tty`, never to standard output, so a log, `tee` or cloud-init cannot catch it), you store it in a password manager or vault, you type `saved`, and it is erased (it only ever touched memory-backed `/dev/shm`). The server keeps just the public `did:key`. The cost is that the key is on this server's screen and in your terminal's scrollback for a moment, so run it in a trusted terminal and clear it after. If you prefer, create the key on a computer you trust (`node deploy/authority-service/create-recovery-key.mjs /secure/location/key.json`) and give the installer only its public `did:key` (`--recovery-did`). Losing the private key does not break the home; it only means you cannot recover the identities without it.

### Unattended installs

Every answer can be a flag or an environment variable instead (`install-home.sh --help` lists them), and `--non-interactive` reports missing answers instead of asking. Put the SMTP URL in a root-owned, mode-600 file with one line, for example `/root/odp-smtp-url`. Use the usual `smtps://user:password@host:465/` form and URL-encode special characters. Supply an existing partner key with `--partner-secret-file` and the same file permissions. The deprecated `--smtp-url` and `--partner-secret` flags expose their values in process arguments.

A recovery key is required. Pass `--recovery-did did:key:...`, or use `--print-recovery-key-once` from a terminal to create the key and show it once. Over SSH, use `ssh -t` to allocate a terminal.

```sh
sudo bash deploy/self-host/install-home.sh --non-interactive \
  --pds-host pds.example.org --contact-email admin@example.org \
  --smtp-url-file /root/odp-smtp-url \
  --partner-id first-client --partner-origin https://app.example.org \
  --partner-verify-url https://app.example.org/odp/verify-adult \
  --recovery-did did:key:z...
```

The dating app must verify its own signed-in user and age/consent from trusted server data, not a browser claim. For an `http-adult` adapter, ODP calls its HTTPS `verifyUrl` with the user's `Authorization: Bearer` token and `X-ODP-Partner-Key`. It must return `{ "subject": "stable-client-user-id", "age": 18, "emailConfirmed": true, "adultConfirmed": true, "consent": true }` or a higher age. The key to configure in the app is generated for you and printed at the end of a successful run; it is always in `/root/odp-partners.json` (mode 600). Several apps, or the `supabase-adult` adapter, go in a JSON file passed as `--partners-file` (format: `partners.example.json`; mode 600). Partner IDs are distinct, and the same AT DID can be verified through several clients. `ODP_HOME_APP_ID` (`--home-app-id`) is the partner that handles requests without an explicit `X-ODP-Client`; it is `cherishly` when present, otherwise the sole partner, and stays fixed once written.

The old way still works: fill a copy of `home.example.env` and `partners.example.json`, set mode 600, and run `sudo bash deploy/self-host/install-home.sh /root/odp-home.env`. The installer rewrites that file with the values it generated; a copy of your original stays beside it as `*.before-installer`.

If a run stops before its end, the next run reminds you that the partner key it generated has to be given to the app, until one run has finished. Repeating the same command with `--partner-id` (and the same origin and check address) reuses the file and goes on; different settings are refused, and the refusal still says that the generated key has not been given to the app. The key is printed only when the output is a terminal; into a log the installer names the file (`/root/odp-partners.json`, mode 600) that holds it instead.

`pds.env` is read by Docker Compose in raw form (`format: raw`), so a password containing `$`, ` #` or quotes arrives in the container exactly as written; this needs Docker Compose 2.30 or newer.

The installer refuses an existing unrelated PDS, occupied ports (80, 443, 31342), weak placeholders and incomplete partner policy, before it installs Docker, Node, Caddy or the home (only small base tools such as Python and curl come first). It does not rotate a recovery key or overwrite another service's web routes. To install only the prerequisites, run `sudo bash deploy/self-host/install-home.sh --prerequisites-only`.

### What gets installed, and how it is trusted

- **Docker Engine and the Compose plugin** from Docker's official apt repository. The repository key is accepted only if it carries Docker's published fingerprint (`9DC8 5822 9FC7 DD38 854A E2D8 8D81 803C 0EBF CD88`).
- **Caddy** from Caddy's official apt repository, key pinned the same way (`6576 0C51 EDEA 2017 CEA2 CA15 155B 6D79 CA56 EA34`). The package's own web service is switched off; ODP runs a dedicated `odp-caddy` service.
- **Node 24** from the official nodejs.org tarball of one fixed version, installed only if its SHA-256 matches the value pinned in `install-prerequisites.sh`. `install-pds.sh --verify-source` pins the upstream PDS installer the same way. Pins change only through a reviewed change.
- Python 3, acl, curl, OpenSSL, xz and DNS tools from the distribution.

The Space URI is in root-only `/etc/open-dating-protocol/space.json`. The public account endpoint is `https://accounts.example.org`; clients read `/v1/config`, then call `/v1/invites` and `/v1/admit` with `X-ODP-Client: <partner-id>` and their own verified bearer token. The user proves their AT DID with a PDS-signed delegation token. A partner's root-only feed token is at `/etc/open-dating-protocol/partner-<id>-feed-token`; its server can poll `/v1/space/changes` and request `/v1/space/credential`. Do not expose that token in a browser.

Check the PDS and authority locally, then check both HTTPS names and a real account handle. Test one real password reset before announcing the home. The operator still needs an encrypted off-host copy: use `install-offsite-sender.sh` and `install-offsite-receiver.sh` on an independent machine, then perform the documented decryption and restore drill. A deleted profile remains in older encrypted backups until their 30-day expiry. Clients can also retain copies they already received.

## Connecting apps across independent homes

Install a home once per dedicated server, with its own PDS hostname, accounts hostname, Space authority and recovery keys. Both homes use the same Open Dating Protocol Lexicons. For the two-home demo, two apps enroll profiles on the first home and the third enrolls on the second. To read shared profiles from either home, configure each of the three apps on both homes.

- Each app supplies a `name` and its public P-256 signing key as `profilePublicJwk` in each home's partners JSON. Use the metadata URL that each home lists for the app in `GET /v1/apps` as its attestation client ID at that home. The private signing key stays with the app.
- Give each app its own server-side feed bearer from each home. Read `GET /v1/profile-directory?after=0&limit=100` with that bearer and keep a cursor per home. The directory points to the owner-controlled Space. Resolve the owner's DID to find its current PDS, request a Space credential as the registered app and read the records and media from that PDS.
- Pass the originating app's ID in `X-ODP-Client` when enrolling members or publishing sharing choices. Apply the owner's allowed-app list to the native Space policy first. The directory publishes a link to each selected app other than the originating app, which already knows its own member. A profile created through a second app on the same home can therefore be shared with the default app.
- Use fictional data for the demo. Check one profile from each home, an edit read by a second app, and a reader rejected when the owner has withheld access.

See the [app integration contract](../../docs/CHERISHLY-SPACES.md#owner-spaces-and-app-sharing) for request shapes and the [reciprocal backup and recovery procedure](README.md#reciprocal-backups-and-cold-recovery) to protect both homes.

## Optional: ten fictional example identities

A fresh home has an empty dating Space, so a client has nothing to show. This optional command fills it with ten clearly fictional operator-owned identities, and nothing else:

```sh
sudo node /opt/open-dating-protocol-admission/examples.mjs load
sudo node /opt/open-dating-protocol-admission/examples.mjs status
```

`demo-01` to `demo-10` under the PDS hostname are **`did:web` identities, not `did:plc`**, so the command makes **no public PLC write**. It mints a key per identity, publishes `https://demo-NN.<pds host>/.well-known/did.json` from root-only `/var/lib/open-dating-protocol/examples`, waits until this home actually serves each document, then creates ten ordinary accounts on the normal PDS with an invite code and that identity's own service-auth token, activates them against the PDS-recommended keys, admits them to the canonical dating Space, and writes one profile and one active listing each: twenty-eight abstract PNG images across the ten and one short MP4 on `demo-03`. Finally it reads every record and blob back through a real Space credential, the same way a partner client does, and refuses to report success otherwise. Those ten then appear in `/v1/space/changes` like any other member, so a client can be developed against real permissioned data.

`/var/lib/open-dating-protocol/examples` is the only place each example's account password and signing key exist, so the daily backup includes that whole directory once it is there, and `verify-backup.sh` and `verify-offsite.py` refuse an archive whose ten examples are not complete. A restore has to put `examples/` back with its archived modes alongside `pds/`, `admission/` and the configuration; without it the ten documents stop resolving and nothing can sign for those accounts again. Archives written before the examples were loaded have no `examples/` directory and stay valid.

Every profile and listing carries `"example": true`, a `Example: ` display name and a `Fictional example: ` headline. Clients must not present one as a real person; see the [connection contract](../../docs/CHERISHLY-SPACES.md). The images are generated colour patterns and the video is a moving test pattern: no faces, no speech, no real locations.

The command works only on this home and only on those ten names. It takes no URL, reads its endpoints from the root-only configuration, refuses any PDS endpoint that is not loopback, and refuses to act on a DID outside `demo-01` to `demo-10` on this host. It stops before writing anything if one of those handles or documents already belongs to something else, if a prepared document is not being served yet, or if a profile, listing or DID document it wrote was edited afterwards. Rerunning it writes no duplicate: a second `load` creates nothing and only repeats the readback. A certificate for each example name is issued before its account exists, because a `did:web` account can only be created after its document resolves; the TLS permission service allows exactly those ten names and only while their prepared documents exist.

The first run on a new host is also the first test of one thing: the PDS resolves `did:web` over the **public** name, so its container must be able to fetch `https://demo-01.<pds host>/.well-known/did.json` through this server's own public address. If `load` stops at account creation after reporting that the document is served, check that from inside the container (`docker exec odp-pds node -e "fetch('https://demo-01.<pds host>/.well-known/did.json').then(r=>console.log(r.status))"`). Nothing has been created at that point, so the command can simply be run again once the route works.

To take them out again:

```sh
sudo node /opt/open-dating-protocol-admission/examples.mjs remove --confirm-remove-examples
```

That deletes the records, Space membership, accounts and documents of exactly those ten identities and leaves every other account, member and record untouched. If this PDS build has no account deletion endpoint, the command empties and deactivates the ten accounts instead and says so; those handles stay taken, so it keeps its own state and finishes the removal when it is run again on a PDS that can delete an account. Editing `fixtures/demo-profiles.json` also requires `remove` first: the loader pins the fixture revision rather than rewriting live records.

The canonical `com.opendatingprotocol.*` Lexicons are published by the ODP namespace authority. An independent home **uses** them and creates its own Space authority DID; it never publishes records under someone else's namespace. The PDS did not dynamically validate third-party schemas on write when this was measured on the alpha, and the beta has not been re-checked for it, so clients validate ODP records locally before writing with `validate:false`.
