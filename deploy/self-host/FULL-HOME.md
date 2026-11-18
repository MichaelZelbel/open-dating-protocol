# Complete independent ODP home

This installer is for a **fresh dedicated Ubuntu 24.04 server** with Docker and Compose, Node 24 or later, Caddy, Python 3, OpenSSL, `setfacl`, `curl`, `tar`, `flock`, and systemd. Ports 80 and 443 must be free. An existing web server needs a separate proxy integration; this command refuses to replace one.

It installs one pinned Spaces-capable AT Protocol PDS, a private ODP dating Space authority, a neutral invite/admission/change-feed service, an HTTPS proxy with account-handle certificates, 16 MiB private media, five-minute health checks and automatic restarts, daily consistent local backups, and an optional command for ten fictional example identities. It does not create a second independent home or an off-host backup destination. The pinned Spaces implementation is alpha and its eventual beta migration still needs testing.

## Prepare the operator-owned identity and trusted partner

On a trusted operator computer, generate a recovery key with Node 24. The file holds the **private** key. Put it in your encrypted vault and keep it off the PDS host. Only copy the printed public `did:key` into the server configuration.

```sh
cd deploy/authority-service
npm ci --omit=dev --ignore-scripts
node create-recovery-key.mjs /secure/location/odp-authority-recovery.json
```

Set up a real adult eligibility service. It must verify its own signed-in user and age/consent from trusted server data, not a browser claim. For an `http-adult` adapter, ODP calls its HTTPS `verifyUrl` with the user's `Authorization: Bearer` token and `X-ODP-Partner-Key`. It must return `{ "subject": "stable-client-user-id", "age": 18, "emailConfirmed": true, "adultConfirmed": true, "consent": true }` or a higher age. Another supported choice is `supabase-adult`, with the Supabase URL, public key, and service key in the partner JSON. Partner IDs are distinct, and the same AT DID can be verified through several clients.

On the new server, copy `home.example.env` to `/root/odp-home.env` and `partners.example.json` to `/root/odp-partners.json`, fill in real values, and set both files to owner root and mode 600. URL-encode special characters in SMTP credentials. Keep this configuration and all generated private files out of Git. Point `pds.example.org`, `*.pds.example.org`, and `accounts.example.org` DNS A records to this server. Set up and verify the SMTP sender domain before inviting users.

Set `ODP_HOME_NAME` for the name shown by this PDS and `ODP_HOME_APP_ID` for the partner that handles requests without an explicit `X-ODP-Client`. The installer uses `cherishly` when that partner is present and otherwise uses the sole partner when there is one. A home with several partners and no Cherishly entry needs an explicit default. This setting stays fixed once a home has written its admission configuration.

```sh
sudo bash deploy/self-host/install-home.sh /root/odp-home.env
```

The command refuses an existing unrelated PDS, occupied ports, missing dependencies, weak placeholders, and incomplete partner policy. It can be rerun with the same authority identity. It does not rotate a recovery key or overwrite another service's web routes.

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

The canonical `com.opendatingprotocol.*` Lexicons are published by the ODP namespace authority. An independent home **uses** them and creates its own Space authority DID; it never publishes records under someone else's namespace. The current alpha PDS does not dynamically validate third-party schemas on write, so clients validate ODP records locally before writing with `validate:false`.
