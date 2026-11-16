# Open Dating Protocol

Open Dating Protocol is a draft set of shared rules for dating apps built on AT Protocol. Its aim is simple: a person's dating profile should live with their AT Protocol account, so they can use more than one dating app without starting over.

**Status: private design draft, 16 November 2026.** The server is running, but no dating client or shared profile network uses these records yet. Cherishly is the intended first client, not the owner of the standard.

The first PDS is live at `pds.opendatingprotocol.com` with Spaces alpha and no real accounts. It is a hosting pilot, not a usable dating service.

## What runs where

| Part | Job |
| --- | --- |
| Personal Data Server (PDS) | Hosts an AT Protocol account and its records. With Spaces, it can also host a space and its access rules. |
| Spaces | Expected to hold dating data with permissioned access. Spaces is in alpha today; the public beta is scheduled for 1 December 2026. |
| Dating client | Shows and edits profiles, follows the shared rules, and applies its own matching and safety rules. Cherishly would be one client; other apps could join. |

Two independently operated PDS hosts would give people a choice of where to keep their accounts. They would not, by themselves, make two independent dating services or guarantee that every client deletes its copies of data.

## In this repository

- [Protocol draft](spec/PROTOCOL.md): current Cherishly field mapping, account and group ownership, extensions, access, and portability.
- [Media design](spec/MEDIA.md): ordered profile images and short video blobs on the account's PDS, with the limits and client playback work.
- [Profile Lexicon](lexicons/com/opendatingprotocol/profile.json) and [listing Lexicon](lexicons/com/opendatingprotocol/listing.json): unpublished draft AT Protocol record types. The [dating Space type](spec/dating-space.proposal.json) is a proposal pending beta tooling. [Single](spec/examples/single-profile.json), [couple](spec/examples/profile.json), [video](spec/examples/video-profile.json), and [listing](spec/examples/listing.json) examples have matching JSON Schemas for design checks.
- [Durable self-host setup](deploy/self-host/README.md): the recommended installer for a persistent PDS with a pinned image, health recovery, backups, and a separate reverse proxy. It uses the Spaces alpha image for fictional data now.
- [Upstream PDS guide](docs/HOSTING.md) and [wrapper](install/install-pds.sh): the official standard PDS installer for a fresh Linux server with free ports 80/443.
- [Disposable Spaces alpha lab](docs/SPACES-ALPHA.md): a small local test container, separate from the durable setup.
- [Fictional test profiles](fixtures/demo-profiles.json): ten varied accounts, profiles and listings loaded by an optional command into the disposable lab.

## Install the durable PDS

On a Linux server with Docker and a domain you control:

```sh
sudo bash deploy/self-host/install.sh --hostname pds.example.org --contact admin@example.org
```

The installer uses a local port and leaves existing web services alone. Read the [self-host guide](deploy/self-host/README.md) for DNS, TLS, backups, and the alpha data limit. It does not make Cherishly a working decentralized dating client yet.

## Before a dating service can launch

The Spaces public beta must ship, and these unpublished Lexicons must be checked against its final documentation before real dating data is stored. A PDS can handle a space's basic access rules and list its writers. Each dating app can use that list or build its own search and matching. The project now controls `opendatingprotocol.com` for its Lexicon namespace; publication and two-client interoperability remain to be done.

## Sources

- [AT Protocol self-hosting guide](https://atproto.com/guides/self-hosting)
- [Official PDS installer and requirements](https://github.com/bluesky-social/pds)
- [Spaces public beta announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [AT Protocol Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)

This repository is private and has no license yet. No permission to redistribute its own contents is granted by its presence on GitHub.
