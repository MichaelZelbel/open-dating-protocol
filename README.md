# Open Dating Protocol

Open Dating Protocol is a draft set of shared rules for dating apps built on AT Protocol. Its aim is simple: a person's dating profile should live with their AT Protocol account, so they can use more than one dating app without starting over.

**Status: live alpha deployment, 16 November 2026.** The first private dating Space and its Lexicons are published. Cherishly is the first client, not the owner of the standard. AT Protocol warns that this alpha may require a difficult migration when the beta arrives.

The first PDS is live at `pds.opendatingprotocol.com` with Spaces alpha. Its neutral account and admission service is at `accounts.opendatingprotocol.com`. A real account has been created; the client launch and migration proof are still in progress.

## What runs where

| Part | Job |
| --- | --- |
| Personal Data Server (PDS) | Hosts an AT Protocol account and its records. With Spaces, it can also host a space and its access rules. |
| Spaces | Expected to hold dating data with permissioned access. Spaces is in alpha today; the public beta is scheduled for 1 December 2026. |
| Dating client | Shows and edits profiles, follows the shared rules, and applies its own matching and safety rules. Cherishly would be one client; other apps could join. |

Two independently operated PDS hosts would give people a choice of where to keep their accounts. They would not, by themselves, make two independent dating services or guarantee that every client deletes its copies of data.

## In this repository

- [Protocol draft](spec/PROTOCOL.md): current Cherishly field mapping, account and group ownership, extensions, access, and portability.
- [Protocol changes](spec/CHANGES.md): corrections to Space URI validation and optional client/member identifiers.
- [Media design](spec/MEDIA.md): ordered profile images and short video blobs on the account's PDS, with the limits and client playback work.
- [Profile Lexicon](lexicons/com/opendatingprotocol/profile.json), [listing Lexicon](lexicons/com/opendatingprotocol/listing.json), and [dating Space type](lexicons/com/opendatingprotocol/datingSpace.json): published under the neutral authority DID. [Single](spec/examples/single-profile.json), [couple](spec/examples/profile.json), [video](spec/examples/video-profile.json), and [listing](spec/examples/listing.json) examples have matching JSON Schemas for design checks.
- [Durable self-host setup](deploy/self-host/README.md): the PDS installer and production authority/account-service overlay, with health recovery, backups, neutral mail, a separate reverse proxy, and an optional loader for ten clearly fictional example identities.
- [Cherishly connection contract](docs/CHERISHLY-SPACES.md): account invitations, membership, Space access and change feed.
- [Account migration](docs/ACCOUNT-MIGRATION.md): tested private Space export/import, media and user-held recovery key sequence.
- [Upstream PDS guide](docs/HOSTING.md) and [wrapper](install/install-pds.sh): the official standard PDS installer for a fresh Linux server with free ports 80/443.
- [Disposable Spaces alpha lab](docs/SPACES-ALPHA.md): a small local test container, separate from the durable setup.
- [Fictional test profiles](fixtures/demo-profiles.json): ten varied accounts, profiles and listings. One optional command loads them into the [disposable lab](docs/SPACES-ALPHA.md), and another loads them into a [production home](deploy/self-host/FULL-HOME.md#optional-ten-fictional-example-identities) as ten operator-owned `did:web` identities, with no public PLC write and a cleanup command for exactly those ten.

## Install the durable PDS

On a Linux server with Docker and a domain you control:

```sh
sudo bash deploy/self-host/install.sh --hostname pds.example.org --contact admin@example.org
```

The installer uses a local port and leaves existing web services alone. Read the [self-host guide](deploy/self-host/README.md) for DNS, TLS, mail, backups and the production overlay.

## Current verification limits

The optional example loader for a production home has run against a live home once, on 16 November 2026. It got as far as ten activated `did:web` accounts with valid documents, their Space membership, and all twenty records with their images and video, which answers the open question of whether the real PDS accepts a `did:web` account whose document this home publishes. Its final step failed: a Space credential read of a single record must also request the MAC the host answers it with, which the loader did not send, so the PDS refused the readback with `InvalidSpaceMac`. That is fixed and covered by a test, but the credential readback itself is unverified on a live home until the loader is rerun there. The rest of its logic, including the `did:web` account creation order, idempotent reruns and the cleanup of exactly its own ten identities, is covered by tests against a fake PDS that enforces the same constraints, and both reverse-proxy layouts were validated and exercised with the pinned Caddy version. The same live run also showed that a restart of the AX41 proxy reinstalls its site snippet from a persistent source under `/opt` and so dropped the example document route; the production overlay now refreshes and reapplies that source itself, which is covered by a test but not yet rerun on the live host.

The alpha Space and published Lexicons work on the live PDS. Same-DID private Space migration, including image and video, was verified across isolated PDS hosts with a private PLC and a user-held recovery key. Off-host restore and a second independent client remain unverified. The [Spaces beta notice](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) warns that alpha installations are not smoothly migratable. Source deletion must be reflected in client indexes, but it cannot erase another party's exported copy.

## Sources

- [AT Protocol self-hosting guide](https://atproto.com/guides/self-hosting)
- [Official PDS installer and requirements](https://github.com/bluesky-social/pds)
- [Spaces public beta announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [AT Protocol Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)

This repository is private and has no license yet. No permission to redistribute its own contents is granted by its presence on GitHub.
