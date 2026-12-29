# Durable self-hosted PDS

For a complete new home with a Space authority, admission/feed service and HTTPS proxy, use the [fresh dedicated server installer](FULL-HOME.md): one command on a bare Ubuntu 24.04 server, which installs Docker, Node and Caddy itself. The base PDS and the AX41-specific overlay below remain available for existing installations.

This is the long-lived server layout for an Open Dating Protocol host. It runs the AT Protocol PDS with a pinned Spaces-capable image. **The image is the Spaces public beta** (the stock Bluesky PDS, `@atproto/pds` 0.6.x). A home that still runs the alpha is not upgraded in place: the installers see its data, refuse and change nothing. Move its accounts with the [account migration tool](../../tools/account-migration/README.md) ([ACCOUNT-MIGRATION.md](../../docs/ACCOUNT-MIGRATION.md)).

The PDS itself can host a Space and its basic membership rules. It can list accounts that have written in a Space. Open Dating Protocol adds shared dating record rules. Each dating app may build its own matching and search; there is no required central dating index.

**Live status, 28 December 2026:** The first host is live at `pds.opendatingprotocol.com` on AX41. It has a permanent authority account and private dating Space, published Lexicons, 16 MiB uploads, neutral mail, a client admission service, and a local backup and health timer. Cherishly runs a second, independent home on its own server. A same-DID private Space migration with media and a user-held recovery key passed in the isolated lab.

Spaces is a beta with no announced date for leaving it, and a Space's data is protected by access control, not end-to-end encryption. The HTTPS proxy denies public `com.atproto.sync.getBlob` requests because an upstream issue can expose private Space media through that endpoint. Verify this rule on the live proxy before enabling member media; the authenticated `com.atproto.space.getBlob` path remains available.

This pilot's public contact is `support@opendatingprotocol.com`, which currently forwards to the existing support inbox. A new independently operated host uses its own hostname and contact.

## What the installer does

- Keeps PDS data in `/var/lib/open-dating-protocol/pds` and private settings in `/etc/open-dating-protocol`.
- Runs one pinned Docker image on a chosen localhost port, with Docker restart after a crash or server reboot. The container runs as the locked system account `odp-pds`, never as a login account ([details](#the-account-the-pds-runs-as)).
- Switches on the PDS's limits against password guessing and writes a bypass key for trusted apps ([details](#sign-in-limits)).
- Names the home after its own hostname: the PDS's service name is the hostname, its home address is `https://<hostname>` and its support address is `mailto:<contact>`. No logo is set.
- Configures a 16 MiB blob upload limit for short profile videos. The profile record limits each video to 30 seconds and 16 MiB. The production overlay updates an existing installation to this value.
- Checks container health every minute. A system timer checks every five minutes and restarts only an unhealthy PDS container. The check itself **fails** (and so alerts, below) when it had to repair the container twice in a row without a healthy check in between, when the Spaces migration reports failures, when an off-host copy is more than 48 hours old, or when the nightly backup has held its lock for more than about an hour. While the backup holds the lock normally the check skips quietly.
- Mails the home's own contact when the PDS check, the backup, the off-host copy or the account-service check fails (next section).
- Makes a consistent local backup each day at 03:15 UTC. It stops the PDS only while it copies the home's own data and settings, starts it again, and then writes the archive from that copy, together with the snapshots of the apps beside the home. The copy needs as much free space as the home's data for the time of the backup and is deleted afterwards. About one week of local backups is kept. If the optional fictional examples are loaded, their credentials and published documents are included too.
- Installs a command that extracts a backup into a temporary directory, checks its SQLite databases, and checks that any fictional examples in it are complete.
- Runs a localhost TLS permission service for account handle certificates. It allows the PDS hostname, active account handles, and the exact names of any prepared fictional example identities. It does not change the public reverse proxy.

The base installer does not change Caddy, DNS, ports 80/443, another PDS, or another Docker container. The production overlay below adds ODP's own authority and account service. The local backups share the same server and are not a substitute for encrypted off-host copies.

## Alerts when a check fails

`odp-pds-health.service`, `odp-pds-backup.service`, `odp-pds-offsite.service` and `odp-authority-health.service` each name `OnFailure=odp-alert@%n.service`. That template unit runs `/opt/open-dating-protocol-pds/odp-alert.py notify <unit>`, which mails `PDS_CONTACT_EMAIL_ADDRESS` from `PDS_EMAIL_FROM_ADDRESS` through `PDS_EMAIL_SMTP_URL`, all read from `/etc/open-dating-protocol/pds.env` (so a home with no SMTP address set cannot send the alert; the alert unit then fails visibly in `systemctl --failed`). The mail says which home, which unit, when, and the command to run (`sudo journalctl -u <unit> -n 100 --no-pager`). It holds no log lines (they can hold member identifiers), no secret and never the SMTP address.

- **One mail per incident.** After a mail the unit is "in an incident" (a marker under `/run/odp-alert/`) and further failures stay quiet. A successful run of the backup or the off-site copy ends the incident (`ExecStartPost=odp-alert.py clear`). The two health checks end it themselves, and only when they found everything healthy: "starting", a skipped run while the backup holds the lock and a first repair also exit 0 but leave the incident open, so one long outage is one mail. Ending an incident can never make a check fail, even when the alert script is missing. A check that flaps between good and bad mails at most once an hour.
- **A failed send leaves no marker**, so the next failure tries again.
- **TLS before login.** An `smtps://` address is encrypted from the start; for `smtp://` the server must offer STARTTLS, or nothing is sent. Only a relay on the same machine (`localhost`, `127.x`, `::1`) may skip TLS.
- The installers (`install.sh`, `install-offsite-sender.sh`, `install-production-authority.sh`; `install-home.sh` and `install-authority.sh` through `install.sh`) put the script and the template unit in place.

## The account the PDS runs as

The PDS container does not run as a login account. On most Linux servers the number 1000 belongs to the first ordinary login account, and any process with the same number can read the container's environment (admin password, signing secrets) through `/proc/<pid>/environ` and its files through `/proc/<pid>/root`. The installer creates the locked system account `odp-pds` (no login, no shell, no home folder), gives it the PDS data directory, and writes its numbers as `PDS_RUN_AS=uid:gid` into `/etc/open-dating-protocol/deploy.env`, which `compose.yaml` requires. It refuses an `odp-pds` account that is not a system account. `install.sh --resume` and `install-production-authority.sh` move a home installed before this change: they stop the PDS, change the owner of its data and start it again, all under the lock the nightly backup uses. Run `sudo bash deploy/self-host/install.sh --resume` once after updating. A second run changes nothing and does not stop the PDS.

## Sign-in limits

The PDS has limits against password guessing: 30 sign-ins per 5 minutes and 300 per day for one account from one address, limits on password-reset mails, and a general limit per address (3000 requests per 5 minutes). They also cover the PDS's own web sign-in page. The PDS applies them only when `PDS_RATE_LIMITS_ENABLED=true`, so the installers write that line into `/etc/open-dating-protocol/pds.env`. A rerun of `install.sh --resume` and `install-production-authority.sh` add it to a home that lacks it and say so; a value already there, including `false`, is kept. The PDS counts visitors by the address a trusted proxy reports in `X-Forwarded-For`, so a reverse proxy that sets it (Caddy does) keeps visitors apart.

**The bypass key.** The installers also write a random `PDS_RATE_LIMIT_BYPASS_KEY` into `pds.env`. An app that signs in for its members from its own server would otherwise be counted as one visitor. Such an app sends the key in the header `x-ratelimit-bypass`, and the PDS lifts every limit for that request. The key gives no other access. Give it only to the servers of apps you trust, send it only to this home, never put it in a browser or a mobile app, and never in a log. Read it on the server with `sudo sed -n 's/^PDS_RATE_LIMIT_BYPASS_KEY=//p' /etc/open-dating-protocol/pds.env`. To replace it, write a new random value into the file (for example the output of `openssl rand -hex 32`), run `docker compose --env-file /etc/open-dating-protocol/deploy.env -f /opt/open-dating-protocol-pds/compose.yaml up --detach --force-recreate`, and give the new value to the apps. A Cherry Seed app on this server gets the key from `install-cherry-seed.sh`: run that installer again after an update to 0.3.4 or newer and after each change of the key.

**A standby home** that checks more than about 100 members on this home within five minutes reaches the general limit for its address. List its address in `PDS_RATE_LIMIT_BYPASS_IPS` in `pds.env` (comma separated, single addresses without a prefix length). The PDS also trusts `X-Forwarded-For` from every address in that list, so list only single servers you control, never a network or a shared address.

**Switching the limits off** takes `PDS_RATE_LIMITS_ENABLED=false` in `pds.env` and the same recreate command; the installers keep that value. Only do this if something else in front of the PDS limits sign-ins.

## Requirements

A Linux server with Docker, Docker Compose 2.30 or newer (the installer checks and says so), systemd, Python 3, OpenSSL, curl, tar, flock, and enough disk for PDS data plus backups. Ubuntu 24.04 is the first tested target. Pick a domain under a **different registrable domain from the dating app**. The [AT Protocol production guide](https://atproto.com/guides/going-to-production) recommends this separation for credentials. The installer accepts the domain before DNS points to the server, but do not create real accounts or announce a public host before routing and email are working.

## Install

On the server, from this repository:

```sh
sudo bash deploy/self-host/install.sh \
  --hostname pds.example.org \
  --contact admin@example.org \
  --port 31338
```

Replace the example names with a domain and contact address you control. The script refuses an existing Open Dating Protocol installation or occupied local port. It does not accept an IP address as the PDS hostname. It creates secrets on the server and never prints them.

Verify the local service:

```sh
curl -fsS http://127.0.0.1:31338/xrpc/_health
docker inspect odp-pds --format '{{.State.Status}} {{.State.Health.Status}}'
systemctl list-timers 'odp-pds-*'
```

The existing reverse proxy must later route the chosen hostname and account handle subdomains to this localhost port. The [official PDS setup](https://github.com/bluesky-social/pds#self-hosting-a-pds) uses wildcard DNS and on-demand TLS with a `/tls-check` policy. The current Spaces alpha image did not serve `/tls-check` in our test, so this repository runs a small replacement permission service on `127.0.0.1:31340`. It allows the PDS hostname, active account handles found in the local PDS database, and the exact names of any prepared fictional example identities. A root-host route alone is enough to check the service but not enough for new user handles.

The PDS uses the official PLC directory and crawler settings. It cannot participate in public federation until its DNS and HTTPS route are working. A reverse proxy that regenerates its global config needs a durable extension point, not a manual edit that its next update will erase.

For Caddy, check the local permission service first:

```sh
curl -i 'http://127.0.0.1:31340/?domain=pds.example.org'
curl -i 'http://127.0.0.1:31340/?domain=unknown.pds.example.org'
```

The first request should return 200 and the second 403. Then merge the following permission rule into Caddy's **existing global block**, and add a site block. Replace the example domain and port, and validate a copy before reloading. Do not create a second global block in an existing Caddyfile.

```caddyfile
{
  on_demand_tls {
    ask http://127.0.0.1:31340/
  }
}

pds.example.org, *.pds.example.org {
  tls {
    on_demand
  }
  @odp_example_did {
    path /.well-known/did.json
    file {
      root /var/lib/open-dating-protocol/examples/did
      try_files {http.request.host}/did.json
    }
  }
  handle @odp_example_did {
    root * /var/lib/open-dating-protocol/examples/did
    rewrite * /{http.request.host}/did.json
    header Content-Type application/did+ld+json
    header Cache-Control no-store
    file_server
  }
  # Caddy's path match is exact, but the PDS also answers a trailing slash, so both forms are blocked.
  @odp_public_blob path /xrpc/com.atproto.sync.getBlob /xrpc/com.atproto.sync.getBlob/*
  handle @odp_public_blob {
    respond "Not found" 404
  }
  handle {
    reverse_proxy 127.0.0.1:31338
  }
}
```

**Keep the `@odp_public_blob` lines on every host.** They stop strangers from fetching members' private media (see the note on `com.atproto.sync.getBlob` at the top of this page). If your proxy has a site for the PDS without them, add them and reload it.

The document route exists for the optional fictional example identities, which are `did:web`. It matches only when that exact file is already there, so a home with no examples loaded sends every request to the PDS as before, including the PDS's own `/.well-known/did.json`. Leaving out `@odp_example_did` and its `handle` block is fine on a host that will never load the examples.

Point both `pds.example.org` and `*.pds.example.org` A records at the server's public IPv4 address. This does not require changing the root domain's existing DNS or mail records.

### AX41 with Godspeed's Caddy

Godspeed regenerates its Caddyfile. The narrow [adapter](integrations/godspeed-caddy-ask.py) adds the TLS permission rule to that file's global block and installs the [site snippet](integrations/pds.opendatingprotocol.com.caddy) at `/etc/caddy/godspeed-addons/open-dating-protocol.caddy`. It routes the PDS hostname and account subdomains to port 31338. Install the adapter and snippet source in a root-owned path and run the adapter as an `ExecStartPre` for `godspeed-https.service`, so it runs after each regeneration. If Godspeed changes its global block, the adapter disables only the dating site snippet and lets Godspeed's own site start. Check a temporary copy and validate the full Caddyfile before changing the live proxy. This environment-specific step is separate from the PDS installer.

After that validation, install the [systemd drop-in](integrations/godspeed-https-odp.conf) with the two integration files and restart Godspeed's proxy. The snippet under `/opt` is the live route's only source: each proxy start copies it over `/etc/caddy/godspeed-addons/open-dating-protocol.caddy`, so a stale copy there silently reverts the route on the next restart. The site-specific overlay below refreshes both integration files from the checkout and reapplies them before it restarts the proxy, which keeps this one manual step limited to the first install.

```sh
sudo install -d -m 0755 /opt/open-dating-protocol-pds/integrations /etc/systemd/system/godspeed-https.service.d
sudo install -m 0755 deploy/self-host/integrations/godspeed-caddy-ask.py /opt/open-dating-protocol-pds/integrations/
sudo install -m 0644 deploy/self-host/integrations/pds.opendatingprotocol.com.caddy /opt/open-dating-protocol-pds/integrations/
sudo install -m 0644 deploy/self-host/integrations/godspeed-https-odp.conf /etc/systemd/system/godspeed-https.service.d/odp.conf
sudo systemctl daemon-reload
sudo systemctl restart godspeed-https.service
sudo systemctl is-active godspeed-https.service
```

## Install a dating Space authority

Any operator of a Spaces-capable ODP PDS can create an independent dating Space authority. Prepare `/etc/open-dating-protocol/authority.env` with `ODP_SPACE_AUTHORITY_PASSWORD` (a new strong password) and `ODP_SPACE_AUTHORITY_RECOVERY_DID` (a public `did:key` whose private key the operator keeps outside the PDS). Set file mode 600. The optional `ODP_SPACE_AUTHORITY_HANDLE` and `ODP_SPACE_AUTHORITY_EMAIL` override the defaults `authority.<PDS hostname>` and the PDS contact email.

```sh
sudo bash deploy/self-host/install-authority.sh
```

This command creates or verifies a private memberspace and writes its URI to root-only `/etc/open-dating-protocol/space.json`. It uses the canonical ODP Lexicons published by the ODP project; a third-party host does not publish records under someone else's namespace. Only the canonical ODP deployment sets `ODP_PUBLISH_CANONICAL_LEXICONS=1`, with `_lexicon.opendatingprotocol.com` pointing to its authority DID. The command does not install Cherishly or an admission service. A client needs a trusted admission policy and Space credentials to use that Space.

## AX41 account and partner service

The AX41 deployment uses a separate site-specific overlay after the base PDS and Caddy route. Store these root-only files in `/etc/open-dating-protocol`, each mode 600: `authority.env`, `admission.env` (trusted client adapter settings and authority password), and `resend-send-key` (scoped SMTP key). The base installer already creates `pds.env` and `deploy.env`. An optional existing partner token file can be placed at `cherishly-feed-token`; the script registers it by hash. The first trusted adult verification adapter is Cherishly. A second client needs a corresponding trusted adapter.

```sh
sudo bash deploy/self-host/install-production-authority.sh
```

This step configures branded recovery email and the 16 MiB upload limit, verifies the authority and private Space, publishes the nine ODP Lexicons, installs the account/admission and feed service on localhost port 31342, adds its Caddy site, refreshes the PDS site snippet and adapter under `/opt/open-dating-protocol-pds/integrations` and reapplies them before validating and restarting Godspeed's proxy, and enables a five-minute health timer. It preserves existing account data. The public endpoint is `https://accounts.opendatingprotocol.com`; its [API contract](../../docs/CHERISHLY-SPACES.md) is separate from the PDS. DNS and mail provider setup are external prerequisites: the live deployment uses Migadu for `support@opendatingprotocol.com` and Resend for `no-reply@mail.opendatingprotocol.com`. Verify both inbound forwarding and a real PDS password reset after any DNS or mail change.

The service is configured through root-only `admission.env`. `ODP_SPACE_AUTHORITY_PASSWORD` is required. Every app is one entry with its own settings. A host with one app sets `ODP_APP_ID`, `ODP_APP_NAME`, `ODP_APP_ORIGIN`, `ODP_APP_SUPABASE_URL`, `ODP_APP_SUPABASE_PUBLIC_KEY`, `ODP_APP_SUPABASE_SERVICE_KEY` and optionally `ODP_APP_PUBLIC_JWK`, `ODP_APP_WEBHOOK_URL` and `ODP_APP_WEBHOOK_TOKEN`. The older `ODP_CHERISHLY_*` names (`ODP_CHERISHLY_ORIGIN`, `..._SUPABASE_*`, `..._APP_PUBLIC_JWK`, `..._WEBHOOK_URL`, `..._WEBHOOK_TOKEN`) are still read for any setting whose new name is unset; the new name wins. With only old names the app is `cherishly`, named Cherishly, with origin `https://cherishly.love` unless set. A host that registers several apps stores a mode-600 `partners.json` beside `admission.env` (see `partners.example.json`); the installer copies it to the private service data directory, and the service reads only that copy. To revoke an app, remove it from the source file (`partners.json` beside `admission.env`; for `install-home.sh`, the file `ODP_PARTNERS_FILE` names) and run the installer again so the copy is replaced and the service restarts; the installer refuses to continue when only the installed copy exists, and a service whose `ODP_PARTNERS_FILE` names a missing file does not start. Each partner has an HTTPS origin, a `name`, one trusted adult verification adapter, an optional `profilePublicJwk` and an optional `webhook` (`url` and `token`). The service calls each app's own webhook every five minutes with that app's own token; one failing webhook does not stop the others. A browser page may use only the app it names with `x-odp-client`: a request whose `Origin` is another app's origin is refused. Requests without an `x-odp-client` header use `ODP_HOME_APP_ID`; when that is unset the only app is used, else `cherishly` if present, else the request is refused. When a partners file is present, the `ODP_APP_*` key, webhook and name settings apply only to the home app (`ODP_APP_ID`, or `cherishly`), and a key set there replaces the file's `profilePublicJwk`. A `supabase-adult` entry has `url`, `publicKey`, and `serviceKey`; an `http-adult` entry has `verifyUrl` and `secret`. The [API contract](../../docs/CHERISHLY-SPACES.md) describes its required response. The installer copies the PDS admin key and Space URI from their existing root-only files. The installer activates a notification callback for Cherishly only when `cherishly-webhook-token` exists. Keep all token files out of Git. The live Caddy integration depends on Godspeed's existing Caddy service; a new host must adapt the site snippet to its own reverse proxy.

Set verification adapters and webhooks to their direct HTTPS endpoints. They do not follow redirects. An installed partners file must remain readable, including when revoking the last app. Remove its entries and keep the file in place to revoke their access.

Owner Spaces use a P-256 signing key per dating app. Give each partner a display name
and a public `profilePublicJwk` with a stable `kid`. The signer keeps the private key.
The home app also accepts its single public JWK in
`ODP_APP_PUBLIC_JWK` (or the older `ODP_CHERISHLY_APP_PUBLIC_JWK`) in `admission.env`. Put matching private JWK material
only in Cherishly's Edge secret `ODP_CHERISHLY_APP_JWK`. The service rejects a key
with a private `d` member. Register each connected app's server-only feed bearer
with `register-client.mjs`. The stable `ODP_ACCOUNTS_ORIGIN` is the HTTPS origin
for the app IDs and directly serves their client metadata. Restart and confirm
`/v1/apps` and each metadata URL before enabling any profile policy that names them.

The accounts origin also publishes a `did:web` document at `/.well-known/did.json`.
Its `#odp-intimate` service points to the origin that handles native PDS access
checks. Keep that hostname stable while it manages Spaces. Confirm the public DID
document resolves and that `/v1/config` returns its matching `intimateManagingApp`
before enabling shared intimate records. Who may read them is decided by the home's
own app (`ODP_HOME_APP_ID`), because only that app knows who matched. It needs a
`supabase-adult` entry and the two service-only database functions
`authorize_intimate_space_read` and `find_intimate_space_for_reader`; Cherishly and
Cherry Seed bring both. If the app has no such entry or a check is unavailable,
access is denied.

Local backups are not enough to guarantee account survival after a host failure. Configure and test encrypted off-host copies before making that claim.

## Optional fictional example identities

After either overlay, an operator can fill an otherwise empty dating Space with ten clearly fictional `did:web` identities, `demo-01` to `demo-10` under the PDS hostname, and remove exactly those ten again:

```sh
sudo node /opt/open-dating-protocol-admission/examples.mjs load
sudo node /opt/open-dating-protocol-admission/examples.mjs status
sudo node /opt/open-dating-protocol-admission/examples.mjs remove --confirm-remove-examples
```

This makes **no public PLC write**: the home publishes each example's DID document itself from root-only `/var/lib/open-dating-protocol/examples`, which is why both proxy layouts serve `/.well-known/did.json` for a prepared example name and send everything else on that name to the PDS, and why the TLS permission service allows exactly those ten names while their documents exist. The full behaviour, safety limits and the `"example": true` marker clients must honour are in the [complete home guide](FULL-HOME.md#optional-ten-fictional-example-identities). It is optional, repeatable, and touches no account, member or record outside those ten.

## Cherry Seed

`install-cherry-seed.sh` puts [Cherry Seed](../../apps/cherry-seed), the open sample dating app, on a fresh Ubuntu 24.04 (or Debian 12) server in one command, with a home for its members' profiles beside it:

```sh
sudo bash deploy/self-host/install-cherry-seed.sh              # asks what it needs
sudo bash deploy/self-host/install-cherry-seed.sh --dry-run    # prints every step, file and command; changes nothing
```

**What it asks** (or takes as flags and `CHERRY_SEED_*` variables for unattended runs; `--help` lists them): the app's name, look preset (`cherry-seed`, `harbour` or `meadow`) and purpose; its domain (the API answers at `api.<domain>`); a contact email (members see it on pages and in mails, and their reports go to it) and a sender address; the SMTP account for all mail of the app; and the home: install one on this server too (`--home local`, the default) or use a home already installed on this server (`--home existing`). A home that is already on this server keeps everything it has (its name, contact, sender, mail account and authority account), also with `--home local`: the installer says so, reads them from the home's own saved settings (`/root/odp-home.env`, or the file you name with `--home-settings-file`) and only adds the app to the home's partners file. To change the home's own answers, run `install-home.sh`. A home that was installed before it saved its settings gets a clear message that says what to give. A home run by someone else is refused with an explanation: it would need an age-check endpoint that Cherry Seed does not have yet. The purpose is kept with your answers; the app has no setting for it yet.

**What it installs:** the prerequisites (`install-prerequisites.sh`); the instance from `deploy/cherry-seed/` (a trimmed Supabase and the app, in Docker) as the service `cherry-seed-<slug>.service`, which starts on boot; Caddy in front with HTTPS for `<domain>` and `api.<domain>` (two sites in `/etc/open-dating-protocol/sites/<slug>.caddy`, which the home's Caddyfile imports, so the home and the app share ports 80 and 443 and `install-home.sh` runs do not remove them); and the home through `install-home.sh`, with the app registered there as a `supabase-adult` app. Before anything is installed it checks that neither name is used by the home or another app on this server, that both DNS names point at this server and that the mail account signs in. The service runs from this checkout, so keep it where it is.

For unattended installs, use `--smtp-url-file /root/odp-smtp-url`. Put one SMTP URL in that root-owned, mode-600 file and URL-encode special characters. The old `--smtp-url` flag is deprecated because its password appears in process arguments.

**Trying the installer without a mail account (test switch):** `--no-email-confirm` confirms every sign-up at once, without mail, so the installed instance can be signed up to and signed in to on a machine with no working SMTP account (the installer is proven this way, in a fresh Ubuntu 24.04 container, by `tests/e2e-cherry-seed-install.sh`). Anyone can sign up with any address while it is on, so it is refused for a real domain: only names ending in `.test`, `.example`, `.invalid`, `.localhost`, `.local` or `.internal`, or `example.com`, `example.net` or `example.org` (and names under them), are accepted unless you also pass `--allow-real-domain`. The installer prints a warning while it is on. It is never saved with your answers: running the installer again without it makes the instance require mail confirmation again. Without the switch, addresses are always confirmed by the mailed link.

**Where things are:** answers in `/etc/cherry-seed/<slug>.env`; the instance's secrets (database password, JWT secret, API keys, the app's signing key, feed and webhook tokens) in `/var/lib/cherry-seed/<slug>/instance.env`; the app's entry for the home in the home's own partners file, `/root/odp-partners.json` (the path the home saves in its settings; an install by an earlier version had it in `/etc/cherry-seed/<slug>.partners.json`, and the next run moves it over). All are mode 600, owned by root, and never printed. The data (database, files) is in the Docker volumes of the Compose project `cherry-seed-<slug>`; the home's data is where `install-home.sh` puts it.

**Update:** `git pull`, then run the same command again. A second run reuses the saved answers, keeps every secret and all data, rebuilds the images and restarts the service. Answers you give again take effect: `--app-port`, `--api-port`, `--look` and `--domain` change the app (the ports are checked first: both must be free or held by this very app, and the run stops with a sentence naming the port otherwise). The name says which app you mean, so give the same one: another name installs a second app beside the first, with its own data, and needs its own domain and ports. The apps the home already has are taken from the partners file the home's saved settings name, so an app you took out there stays out. The app id cannot change: the home keeps its members' sharing choices under it, so a different `--app-id` is refused. A mail account or domain that fails its check is not kept, and the mail account saved before stays: at a terminal the installer asks again for it; unattended it names the flag (`--smtp-url-file`, `--domain`) and the saved file.

**Backup and restore of the app.** The home's nightly backup (03:15 UTC) covers the home only. For each app the installer adds `cherry-seed-backup@<slug>.timer`, which runs at 03:00 UTC and writes a snapshot into `/var/lib/open-dating-protocol/apps/<slug>/` (root only): the database (accounts, matches, chats, file records) as a `pg_dump` file, the secret store of the database with its key, the uploaded files with their attributes, `instance.env` and the saved answers in `/etc/cherry-seed/<slug>.*`. `instance.env` matters most: its `CS_MANAGED_KEY` decrypts the members' home passwords and recovery keys, so a database without it is not enough. The snapshot is built beside the old one and replaces it only when complete, so a failed night leaves yesterday's. The home's `backup.sh` then takes `apps/` into its archive, and with it into the encrypted off-host copy; `verify-backup.sh` and `verify-offsite.py` check that every snapshot is complete and readable. A failed snapshot, or a last good snapshot older than 30 hours (`cherry-seed-backup-check@<slug>.timer` looks four times a day), is mailed to the home's contact address like any other failed check. The installer takes the first snapshot at the end of its run. The file store is frozen for the few seconds a snapshot takes, so an upload at that moment may fail once.

To restore on a new server: install the home from its backup as described under "Backups and restore test" below, so that `apps/<slug>/` is on the disk; then

```sh
sudo bash deploy/self-host/restore-cherry-seed.sh <slug> /path/to/extracted/apps/<slug>   # puts secrets, database, secret store and files back; refuses if the app already has data here
sudo bash deploy/self-host/install-cherry-seed.sh --name "<name>" ...                    # the same command as the first time: reuses the restored secrets, starts the app
```

The restored app signs members in with their old passwords and shows their files; `restore-cherry-seed.sh` refuses to run over an app that has data. A restore that stops half-way removes only what it created itself, so you run the same command again. Tried for real: a snapshot of an instance with an account, an uploaded file and a secret-store entry was restored on a fresh instance, where the account signed in, the file downloaded and the secret was readable.

**Remove** (one app; the home stays). As root:

1. Stop the app and its nightly jobs: `systemctl disable --now cherry-seed-<slug>.service cherry-seed-backup@<slug>.timer cherry-seed-backup-check@<slug>.timer`, then `rm /etc/systemd/system/cherry-seed-<slug>.service`. If it was the last app: `rm /etc/systemd/system/cherry-seed-backup@.* /etc/systemd/system/cherry-seed-backup-check@.* /opt/open-dating-protocol-pds/cherry-seed-app-backup.sh`; then `systemctl daemon-reload`.
2. Remove the containers, volumes and the instance's secrets: `sudo XDG_STATE_HOME=/var/lib bash deploy/cherry-seed/down.sh --name "<name>"`. **This deletes the app's data.** Keep `/var/lib/open-dating-protocol/apps/<slug>` (the last snapshot) if you may need it: it is also in the home's backups; `rm -rf` it when you do not. Delete what a stopped snapshot may have left beside it too: `rm -rf /var/lib/open-dating-protocol/.apps-<slug>.*`.
3. Take the app out of the Caddy setup: delete `/etc/open-dating-protocol/sites/<slug>.caddy` and `systemctl restart odp-caddy.service`; delete `/etc/cherry-seed/<slug>.*`.
4. Take the app out of the home. First look at `grep ODP_HOME_APP_ID /etc/open-dating-protocol/admission.env`. If it names this app, the home's default app is this one and the installer does not change that (it would have to reconcile the members' sharing choices): then leave the app's entry in the partners file in place (the app is only switched off) or remove the home as well. Otherwise remove the entry from the home's own partners file (the one `ODP_PARTNERS_FILE` names in `/root/odp-home.env`, normally `/root/odp-partners.json` as in this command) and let the home pick it up: `python3 -c "import json; f='/root/odp-partners.json'; d=json.load(open(f)); d.pop('<app-id>'); json.dump(d, open(f,'w'), indent=2)"`, `rm /etc/open-dating-protocol/partner-<app-id>-feed-token`, then `sudo bash deploy/self-host/install-home.sh` (it installs the changed file and restarts the account service; a reinstall under the same app id works afterwards). Never delete `/root/odp-partners.json` or `/root/odp-home.env` themselves: the home's next update reads them. An app installed by an earlier version also leaves `/etc/cherry-seed/<slug>.partners.json`, which the home may still point to: run the home's update once (`install-home.sh`, or the Cherry Seed command of another app) before you delete it, or edit `ODP_PARTNERS_FILE` in `/root/odp-home.env` to `/root/odp-partners.json` after copying the file there.

## Backups and restore test

The daily timer writes root-only archives to `/var/backups/open-dating-protocol`. The archives include account data and server secrets, and, on a home that loaded the optional fictional examples, the whole `/var/lib/open-dating-protocol/examples` directory: `state.json` holds each example account's password and signing key, which exist nowhere else, and `did/<handle>/did.json` is the document this home publishes for it. They must be encrypted before being copied off-host. After any new install or update, run a backup and a non-destructive restore test:

```sh
sudo /opt/open-dating-protocol-pds/backup.sh
sudo /opt/open-dating-protocol-pds/verify-backup.sh /var/backups/open-dating-protocol/odp-pds-YYYYMMDDTHHMMSSZ.tar.gz
```

The verify command checks the checksum, extracts into a temporary directory, and checks each SQLite database. When something is missing it names it. A home that has only the PDS (made by `install.sh` alone) passes too; the command then says that the backup holds no account service. When the archive carries an `examples/` directory it also checks that all ten example identities still have their password, signing key and `did.json`; an archive written before the examples existed has no such directory and stays valid. A home that is another home's standby (`docs/STANDBY-HOME.md`) also gets its `standby/` directory (enrolled members' copies, rotation keys, the attestation key) in the archive, which makes the archive larger; verification refuses a `standby/` without its `attestation-key.json` and `standby.sqlite`. A home with Cherry Seed apps also has an `apps/` directory (one snapshot per app, see the Cherry Seed section): verification refuses a snapshot that lacks its database dump, secret store, files, `instance.env` or checksums, checks every checksum and that the dumps are database dumps (and, when the app's database runs on this server, reads the dump back with `pg_restore --list`). `verify-offsite.py` does the same checks on the decrypted copy. Archives without `apps/` stay valid. When you restore `standby/`, give it to `odp-standby:odp-standby`, mode 700. The verify command does not replace the running server. To recover a real server, use a fresh isolated host, install the same image and hostname, stop its new container, verify the archive, then restore its `pds/`, `admission/`, `examples/` (only if the archive has one) and `open-dating-protocol/` directories to their original paths. The files carry the account numbers of the old server, so before both services start run `install.sh --resume` and then `install-home.sh`: they give `pds/` and `admission/` to the accounts of this server. Restore `examples/` with its archived modes — `state.json` stays mode 600 and root-owned, its directory 751 and `did/` 755 — so the proxy can serve each document while the credentials stay root-only. Keep the restored server private until its health and identity are checked. Do not restore an alpha archive into a beta image; the [AT Protocol beta announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) warns that alpha migration will not be smooth. Extraction and SQLite integrity were tested; a full isolated server restore still needs verification.

### Encrypted off-host copies

The off-host receiver accepts only new `.age` ciphertext files through restricted SSH keys. It has no decryption key and cannot run general shell commands. Generate an age identity on a trusted operator computer, store the private identity in an encrypted, recoverable secret store, and pass **only its public recipient** to the PDS host. Never copy the private age identity to either server. A separate Ed25519 SSH key is generated on the PDS host solely for backup upload.

1. On the backup host, prepare a verified SSH host-key line (`HOST ssh-ed25519 KEY`) and copy that public line to the PDS host. Verify its fingerprint from the backup host's own `/etc/ssh/ssh_host_ed25519_key.pub`; do not trust a network scan alone.
2. On the PDS host, run `sudo bash deploy/self-host/install-offsite-sender.sh --recipient age1... --host HOST --host-key-file /path/to/verified-known-hosts`. It creates `/etc/open-dating-protocol/offsite-ssh.pub` and enables a 03:45 UTC sender timer.
3. On the backup host, run `sudo bash deploy/self-host/install-offsite-receiver.sh /path/to/offsite-ssh.pub`. It creates a restricted `odp-offsite` account and `/srv/odp-offsite-backups`, without changing other services. It enables a daily 04:30 UTC retention timer.
4. Run the local backup, then `sudo systemctl start odp-pds-offsite.service` on the PDS host. Confirm one `.age` file exists on the backup host. Copy that ciphertext to the trusted operator computer and run `python3 deploy/self-host/verify-offsite.py backup.tar.gz.age --identity /path/to/private-age-identity` in **Linux or WSL**. Keep WSL's temporary directory in its Linux filesystem, which is on drive C in the tested setup. Windows itself cannot extract AT DID paths containing colons. The verifier decrypts only in a temporary directory, checks PDS, authority, admission, configuration and SQLite integrity, checks the fictional examples if the archive carries them, then removes the temporary plaintext. A separate isolated private-lab drill booted a restored PDS and authority and read a private profile, PNG and MP4 with a fresh Space credential. The real off-host ciphertext was also decrypted and its six SQLite databases checked. A full boot of the real production archive on another host remains unverified.

The sender verifies the local archive checksum and refuses to start a transfer of a snapshot more than two hours old. It retains the encrypted bytes and digest privately until the peer acknowledges the upload and the local receipt is durable. A dropped connection retries those same bytes, even if the plaintext snapshot has expired. If the recipient, host, user or pinned host key of a destination was changed on purpose while a copy was waiting, that copy is encrypted for the old destination and can never be sent to the new one: the sender moves it aside (`offsite-superseded[.NAME]`, one per destination, never sent anywhere), says so in one log line, and encrypts a fresh one for the new destination from the local backup. The copy kept aside is deleted only after the new destination has accepted a fresh copy; a second change while transfers keep failing replaces it, so nothing piles up. A damaged waiting record is still refused. Transfer uses the pinned host key and an upload-only SSH command. The receiver checks ciphertext SHA-256 and will neither overwrite an existing copy nor accept arbitrary filenames. Its daily timer deletes ciphertext older than 30 days. A profile deletion appears in the next successful daily backup; older copies can retain the deleted data for up to 30 days. A failed backup must be investigated before the last recoverable copy expires. Deletion cannot retract exports already held by clients.

### Several off-host destinations

One home can send its daily encrypted copy to more than one place. The main destination is `/etc/open-dating-protocol/offsite-backup.env`, as before. Each further destination is added with `--name`:

```sh
sudo bash deploy/self-host/install-offsite-sender.sh --name cherishly-home --prepare-key
sudo bash deploy/self-host/install-offsite-sender.sh --name cherishly-home --recipient age1... --host HOST --host-key-file /path/to/verified-known-hosts
```

That creates `offsite-backup.d/cherishly-home.env` and a separate SSH key and pinned host key just for it (`offsite-ssh-cherishly-home`, `offsite-known-hosts-cherishly-home`), and each destination has its own age recipient. The one sender service and timer handle them all: it encrypts once per destination, sends each in turn, keeps each destination's retry state and receipt apart (`offsite-pending.NAME`, `offsite-last-receipt.NAME`, `offsite-last-success.NAME`), and a destination that is down does not stop the others or lose its copy: it is retried alone on the next run, and the service ends with an error so the timer's failure is visible. The health check requires a success within 48 hours from every configured destination. Adding a destination makes the health check fail until its first successful send, so run `sudo systemctl start odp-pds-offsite.service` right after installing it. Each destination holds its own pending encrypted copy while it retries, so allow for one extra copy per destination on a small disk. The extra-destination directory is root-only and the files in it are run by the sender as root, so the sender refuses a file that its own user does not own.

### Reciprocal backups and cold recovery

Each home can receive its peer's encrypted archives while running its own daily backup and sender. Give the two homes different age recipients. Store the corresponding private recovery identities outside both servers, where an authorized operator can reach them after a host loss. Keep the home recovery keys and original domain administration recoverable as well.

1. On each home run `sudo bash deploy/self-host/install-offsite-sender.sh --prepare-key`. This prints the location of the SSH public key without activating a transfer. Exchange the two public upload keys and verify the host-key fingerprints.
2. On Home B run `sudo bash deploy/self-host/install-offsite-receiver.sh --peer open-dating /secure/home-a-offsite-ssh.pub`. On Home A use `--peer open-meet` and Home B's public key. The forced SSH command limits each sender to its own directory in `/srv/odp-offsite-backups/peers/`. Existing receiver keys remain authorized for their original paths.
3. Run the sender installer on each home with **that home's own age recipient** and its peer's verified SSH host key. Run a fresh local backup and then the sender service on each home. Confirm one ciphertext in each peer directory. Without `--name` the sender installer sets the home's main destination and replaces any earlier one. A home that keeps its existing off-host copy and also sends to its peer adds the peer as a further destination instead: `--name NAME` (see below).
4. Keep the sender's `/var/lib/open-dating-protocol/offsite-last-receipt` (and, with several destinations, each `offsite-last-receipt.NAME`) in a trusted recovery record outside both homes. The receipt contains the latest accepted archive name and ciphertext digest. Recover a new copy from each direction using its sender's private key and the matching receipt on the trusted operator machine. Check that the peer operator holds only ciphertext and its own key.

Use the existing verifier to keep the checked plaintext in a new mode-700 staging directory for a recovery drill:

```sh
python3 deploy/self-host/verify-offsite.py /secure/odp-pds-YYYYMMDDTHHMMSSZ.tar.gz.age \
  --identity /secure/source-home-age.key --sha256 TRUSTED_CIPHERTEXT_DIGEST \
  --stage-dir /secure/odp-restore-staged
```

The staging command requires the trusted checksum and refuses existing directories and live Open Dating Protocol paths. It checks the archive paths, databases and any bundled sample identities before keeping the extracted copy. Use a receipt you trust independently of the storage peer. Age protects the contents in storage, but a party that knows the public recipient can encrypt a different archive. The sender receipt gives you the expected ciphertext hash. Protect the private files in staging as you would the original server.

For a same-address recovery after host loss:

1. Use a fresh, isolated Linux machine or VM with dedicated ports, storage and service names. If the peer provides the physical machine, run the recovered home in a separate VM so it keeps its own service. Fence the failed instance so it cannot resume writes. Keep public DNS unchanged during preparation.
2. Bootstrap the base PDS using the saved `PDS_HOSTNAME`, `PDS_LOCAL_PORT` and the exact backed-up image tag in `deploy.env` (run `deploy/pds-patched/build.sh` first so it exists). Stop the bootstrap PDS and its health and backup timers before replacing state. Copy staged `pds/`, `admission/` and any `examples/` and `standby/` to `/var/lib/open-dating-protocol/` and staged `open-dating-protocol/` to `/etc/`. Keep the configuration root-owned and private. Give PDS data to the local `odp-pds` account: the `PDS_RUN_AS=uid:gid` line in the restored `deploy.env` holds the numbers of the old machine's `odp-pds` account, which differ on this one; run `sudo bash deploy/self-host/install.sh --resume`, which creates the account here, recomputes `PDS_RUN_AS` and changes the owner of the data. The admission data needs nothing here: the installer in step 3 creates the local `odp-admission` account and gives it `admission/`. Keep the example credential file root-only at mode 600 and the example documents readable by the home proxy.
3. Run the full-home installer with the recovered PDS and accounts hostnames, original authority and primary app, and a private copy of the recovered partners configuration. It reuses the saved home state and regenerates local services and permissions. Keep automated backup sends and app webhooks fenced while testing. Reconcile any deletions or access revocations that occurred after the archive snapshot.
4. Before reopening, check the original authority DID, one account's profile, a listing and its private media with a fresh approved app credential. Check that an unapproved app cannot read them. Connected apps keep their directory cursor: the account service continues its event numbers above every number it gave out before, so nobody has to reset anything in an app. Point the original PDS, handle subdomains and accounts hostname to the replacement and verify TLS and app reads before reopening normal writes.

The default schedule takes one snapshot per day. Recovery uses the last successful snapshot and requires operator action. It can lose changes made since that snapshot.

## Updates

The home runs a patched PDS: `deploy/pds-patched/` takes the pinned stock image and makes `authorizeSpaceSync` fetch an app's client metadata on every call, so an app removed from the partners file is refused at once instead of when the PDS's one-hour cache expires. `install.sh` builds it locally as `odp-pds-lab:<12 hex digits of the sha256 of the Dockerfile and patch>` and records that tag in `deploy.env`; a rerun of `install.sh` switches an older install to it. The base image digest is in the Dockerfile; before moving it, check that `patch-pds.mjs` still finds its target (it fails the build otherwise), and a restore on a new host needs `deploy/pds-patched/build.sh` run first. The image is pinned in `/etc/open-dating-protocol/deploy.env`. There is no watchtower and no automatic image update. Before a reviewed change to the base digest in `deploy/pds-patched/Dockerfile`, test the new image on a separate host, make a backup, verify that it restores, and keep a copy off-host. Then run `deploy/pds-patched/build.sh`, write the tag it prints into the `&pds-image` line of `deploy/cherry-seed/compose.yaml`, rerun `install.sh` to record it in the private deployment file, and run `docker compose --env-file /etc/open-dating-protocol/deploy.env -f /opt/open-dating-protocol-pds/compose.yaml up --detach`. Check health and a Spaces endpoint afterward. A PDS image can change its database schema without a downgrade path, so keep a backup before every base-digest change. The home sets `PDS_SPACES_MIGRATION=enabled` in `pds.env`: the beta PDS then gives every account an encryption key (`#atproto_kem`) and publishes it to the account's DID document in the background (`disabled` pauses it, `complete` stops it once every account is done). `health.sh` prints its progress from `/xrpc/_health` (`spacesMigration`) and counts a `failing` number above zero as unhealthy. The Space and record addresses a home stores and returns are in the beta form `at:space/{authorityDid}/{type}/{skey}`.

## Current limits

The live PDS advertises 16 MiB uploads and rejects anonymous public reads of private Space blobs. Apps must read each host's advertised limit and enforce the smaller of the host and record limits. Private Space migration across isolated hosts passed; a full boot of a real off-host backup on another server and interoperability with an independently written client still need proof.
