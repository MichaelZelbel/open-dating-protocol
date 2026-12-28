# Open Dating Protocol

Website: [opendatingprotocol.com](https://opendatingprotocol.com)

Open Dating Protocol is a draft set of shared rules for dating apps built on AT Protocol. Its aim is simple: a person's dating profile should live with their AT Protocol account, so they can use more than one dating app without starting over.

**Status: draft on the AT Protocol Spaces public beta (live since 1 December 2026).** The first private dating Space and its Lexicons are published. Cherishly is the first client, not the owner of the standard. Spaces is a beta: Bluesky has announced no date for leaving it, and the data in a Space is protected by access control on the hosts that serve it, not by end-to-end encryption.

The first PDS is live at `pds.opendatingprotocol.com` on the Spaces public beta (the stock Bluesky PDS, pinned by digest, with one small patch). Its neutral account and admission service is at `accounts.opendatingprotocol.com`. Everything in this repository installs and expects the beta: a Space is addressed `at:space/{authorityDid}/{type}/{skey}`.

Since 16 November 2026 this host has held real Cherishly profiles, and on 3 December 2026 it moved from the alpha to the beta. Private media is read through the authenticated Space API; the public sync blob endpoint must be denied at the HTTPS proxy because of the documented upstream leak.

## What runs where

| Part | Job |
| --- | --- |
| Personal Data Server (PDS) | Hosts an AT Protocol account and its records. With Spaces, it can also host a space and its access rules. |
| Spaces | Holds dating data and controls who may read it. Spaces has been in public beta since 1 December 2026. |
| Dating client | Shows and edits profiles, follows the shared rules, and applies its own matching and safety rules. Cherishly is the first client; other apps can join. |

Two independently operated PDS hosts would give people a choice of where to keep their accounts. They would not, by themselves, make two independent dating services or guarantee that every client deletes its copies of data.

## In this repository

- [Protocol draft](spec/PROTOCOL.md): current Cherishly field mapping, account and group ownership, extensions, access, and portability.
- [Protocol changes](spec/CHANGES.md): corrections to Space URI validation and optional client/member identifiers.
- [Media design](spec/MEDIA.md): ordered profile images and short video blobs on the account's PDS, with the limits and client playback work.
- [Profile Lexicon](lexicons/com/opendatingprotocol/profile.json), [listing Lexicon](lexicons/com/opendatingprotocol/listing.json), and [dating Space type](lexicons/com/opendatingprotocol/datingSpace.json): published under the neutral authority DID. [Single](spec/examples/single-profile.json), [couple](spec/examples/profile.json), [video](spec/examples/video-profile.json), and [listing](spec/examples/listing.json) examples have matching JSON Schemas for design checks.
- Chats: [chat Space type](lexicons/com/opendatingprotocol/chatSpace.json), [chat](lexicons/com/opendatingprotocol/chat.json) and [chat message](lexicons/com/opendatingprotocol/chatMessage.json) Lexicons. Each person keeps their own copy of a chat in a Space of their own. Intimate tags: [intimate Space type](lexicons/com/opendatingprotocol/intimateSpace.json) and [intimate profile](lexicons/com/opendatingprotocol/intimateProfile.json). These have no JSON Schemas yet.
- [Complete home installer](deploy/self-host/FULL-HOME.md): fresh server to running home with one command, for people who want to run their own node.
- [Cherry Seed on one machine](deploy/cherry-seed/README.md): one command starts a runnable Cherry Seed (Supabase backend, app, optional local home) in Docker for a trial, and one command removes it.
- [Durable self-host setup](deploy/self-host/README.md): the PDS installer and production authority/account-service overlay, with health recovery, backups, neutral mail, a separate reverse proxy, and an optional loader for ten clearly fictional example identities.
- [App contract](docs/CHERISHLY-SPACES.md): what any dating app, not only Cherishly, calls on a home: account invitations, membership, Space access and change feed.
- [Standby homes](docs/STANDBY-HOME.md): a live copy of a member's profile on a second home, and takeover if the primary home is lost.
- [Account migration](docs/ACCOUNT-MIGRATION.md): tested private Space export/import, media and user-held recovery key sequence.
- [Upstream PDS guide](docs/HOSTING.md) and [wrapper](install/install-pds.sh): the official standard PDS installer for a fresh Linux server with free ports 80/443.
- [Disposable Spaces lab](docs/SPACES.md): a small local test container on the Spaces beta, separate from the durable setup.
- [Two homes and three apps](demo/README.md) runs the fictional cross-home discovery, editing and revocation demo in an isolated Docker network.
- [Fictional test profiles](fixtures/demo-profiles.json): ten varied accounts, profiles and listings. One optional command loads them into the [disposable lab](docs/SPACES.md), and another loads them into a [production home](deploy/self-host/FULL-HOME.md#optional-ten-fictional-example-identities) as ten operator-owned `did:web` identities, with no public PLC write and a cleanup command for exactly those ten.

## Run your own home

A complete independent home (account server, private dating Space, invite and admission service, HTTPS, health checks and backups) goes up on a fresh Ubuntu 24.04 server with one command. Nothing is installed by hand first; the installer adds Docker, Node, Caddy and the rest itself.

1. Get a fresh server and point three DNS records at it: `pds.example.org`, `*.pds.example.org` and `accounts.example.org`.
2. Run `sudo bash deploy/self-host/install-home.sh` from a copy of this repository.
3. Answer the questions (names, contact and mail account, the dating app to trust). It creates every secret it can, checks DNS, mail and the app's age-check endpoint, and tells you exactly what is missing.

A home needs at least one dating app that checks that its members are adults. If you have no app, install the sample app Cherry Seed together with a home instead, in one command: see [Cherry Seed on a server](deploy/self-host/README.md#cherry-seed).

The [complete home guide](deploy/self-host/FULL-HOME.md) covers the questions, unattended installs, the recovery key and what is trusted. The lower-level [self-host guide](deploy/self-host/README.md) describes the base PDS installer (`deploy/self-host/install.sh`) and the production overlay it is built from.

## Current verification limits

On 16 November 2026 the production home loaded ten activated `did:web` accounts into the canonical dating Space, with twenty profile and listing records, twenty-eight PNG images, and one MP4. A second `load` created zero accounts, memberships, or records and read all twenty records and twenty-nine blobs back through a Space credential. The example identity route also served its documents after a live HTTPS service restart. The local backup restored all ten example credentials and documents, and an encrypted copy was accepted by the off-host receiver. These checks ran on the Spaces alpha.

Same-DID private Space migration, including image and video, was verified across isolated PDS hosts with a private PLC and a user-held recovery key, on the alpha and again on the beta; on 28 December 2026 the lab also moved chats and intimate tags without opening them to any app. Off-host restore and a second independent client remain unverified. The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) warned that alpha installations are not smoothly migratable, so the live homes are moved with the [account migration tool](tools/account-migration/README.md), not upgraded in place. Source deletion must be reflected in client indexes, but it cannot erase another party's exported copy.

## Sources

- [AT Protocol self-hosting guide](https://atproto.com/guides/self-hosting)
- [Official PDS installer and requirements](https://github.com/bluesky-social/pds)
- [Spaces public beta announcement](https://atproto.com/blog/the-spaces-public-beta-is-now-live) and the [earlier beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [AT Protocol Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Contributing

Bug reports and protocol proposals are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Report a security problem privately to support@opendatingprotocol.com, never in a public issue. See [SECURITY.md](SECURITY.md).
