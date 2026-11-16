# Complete independent ODP home

This installer is for a **fresh dedicated Ubuntu 24.04 server** with Docker and Compose, Node 24 or later, Caddy, Python 3, OpenSSL, `setfacl`, `curl`, `tar`, `flock`, and systemd. Ports 80 and 443 must be free. An existing web server needs a separate proxy integration; this command refuses to replace one.

It installs one pinned Spaces-capable AT Protocol PDS, a private ODP dating Space authority, a neutral invite/admission/change-feed service, an HTTPS proxy with account-handle certificates, 16 MiB private media, five-minute health checks and automatic restarts, and daily consistent local backups. It does not create a second independent home or an off-host backup destination. The pinned Spaces implementation is alpha and its eventual beta migration still needs testing.

## Prepare the operator-owned identity and trusted partner

On a trusted operator computer, generate a recovery key with Node 24. The file holds the **private** key. Put it in your encrypted vault and keep it off the PDS host. Only copy the printed public `did:key` into the server configuration.

```sh
cd deploy/authority-service
npm ci --omit=dev --ignore-scripts
node create-recovery-key.mjs /secure/location/odp-authority-recovery.json
```

Set up a real adult eligibility service. It must verify its own signed-in user and age/consent from trusted server data, not a browser claim. For an `http-adult` adapter, ODP calls its HTTPS `verifyUrl` with the user's `Authorization: Bearer` token and `X-ODP-Partner-Key`. It must return `{ "subject": "stable-client-user-id", "age": 18, "emailConfirmed": true, "adultConfirmed": true, "consent": true }` or a higher age. Another supported choice is `supabase-adult`, with the Supabase URL, public key, and service key in the partner JSON. Partner IDs are distinct, and the same AT DID can be verified through several clients.

On the new server, copy `home.example.env` to `/root/odp-home.env` and `partners.example.json` to `/root/odp-partners.json`, fill in real values, and set both files to owner root and mode 600. URL-encode special characters in SMTP credentials. Keep this configuration and all generated private files out of Git. Point `pds.example.org`, `*.pds.example.org`, and `accounts.example.org` DNS A records to this server. Set up and verify the SMTP sender domain before inviting users.

```sh
sudo bash deploy/self-host/install-home.sh /root/odp-home.env
```

The command refuses an existing unrelated PDS, occupied ports, missing dependencies, weak placeholders, and incomplete partner policy. It can be rerun with the same authority identity. It does not rotate a recovery key or overwrite another service's web routes.

The Space URI is in root-only `/etc/open-dating-protocol/space.json`. The public account endpoint is `https://accounts.example.org`; clients read `/v1/config`, then call `/v1/invites` and `/v1/admit` with `X-ODP-Client: <partner-id>` and their own verified bearer token. The user proves their AT DID with a PDS-signed delegation token. A partner's root-only feed token is at `/etc/open-dating-protocol/partner-<id>-feed-token`; its server can poll `/v1/space/changes` and request `/v1/space/credential`. Do not expose that token in a browser.

Check the PDS and authority locally, then check both HTTPS names and a real account handle. Test one real password reset before announcing the home. The operator still needs an encrypted off-host copy: use `install-offsite-sender.sh` and `install-offsite-receiver.sh` on an independent machine, then perform the documented decryption and restore drill. A deleted profile remains in older encrypted backups until their 30-day expiry. Clients can also retain copies they already received.

The canonical `com.opendatingprotocol.*` Lexicons are published by the ODP namespace authority. An independent home **uses** them and creates its own Space authority DID; it never publishes records under someone else's namespace. The current alpha PDS does not dynamically validate third-party schemas on write, so clients validate ODP records locally before writing with `validate:false`.
