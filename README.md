# Open Dating Protocol

Open Dating Protocol is a draft set of shared rules for dating apps built on AT Protocol. Its aim is simple: a person's dating profile should live with their AT Protocol account, so they can use more than one dating app without starting over.

**Status: private design draft, 16 November 2026.** No dating service, Spaces authority, or shared profile network is running from this repository yet. Cherishly is the intended first client, not the owner of the standard.

## What runs where

| Part | Job |
| --- | --- |
| Personal Data Server (PDS) | Hosts an AT Protocol account and its records. This is standard AT Protocol software, not a dating server. |
| Spaces | Expected to hold dating data with permissioned access. Spaces is in alpha today; the public beta is scheduled for 1 December 2026. |
| Dating service | Implements the shared profile rules, grants access, finds eligible profiles, and applies its own safety rules. This part still needs software and a stable Spaces beta. |
| Client | Shows and edits profiles. Cherishly would be one client; other apps could join on the same terms. |

Two independently operated PDS hosts would give people a choice of where to keep their accounts. They would not, by themselves, make two independent dating services or guarantee that every client deletes its copies of data.

## In this repository

- [Protocol draft](spec/PROTOCOL.md): profile, access, portability, deletion, and client rules.
- [Profile example](spec/examples/profile.json) and [draft schema](spec/profile.schema.json): a small starting format, not an AT Protocol Lexicon yet.
- [Home server guide](docs/HOSTING.md) and [installer wrapper](install/install-pds.sh): install a standard PDS using the upstream installer. This does **not** install Spaces alpha or a dating service.
- [Spaces alpha lab](docs/SPACES-ALPHA.md) and [lab script](install/spaces-alpha-lab.sh): run a separate test PDS locally with synthetic data only.

## Host a standard PDS

On a supported Linux server with a public IPv4 address, a domain, and ports 80 and 443 available:

```sh
bash install/install-pds.sh --check
bash install/install-pds.sh --install
```

Read [the hosting guide](docs/HOSTING.md) for DNS, home-network requirements, and what the installer actually does.

## Before a dating service can launch

The Spaces public beta must ship, the permissioned record format must be checked against its final documentation, and the dating authority and discovery service must be built and tested. The namespaced AT Protocol Lexicons also need a neutral domain controlled by this project. This draft intentionally does not claim any of those steps are complete.

## Sources

- [AT Protocol self-hosting guide](https://atproto.com/guides/self-hosting)
- [Official PDS installer and requirements](https://github.com/bluesky-social/pds)
- [Spaces public beta announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta)
- [AT Protocol Spaces proposal](https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md)

This repository is private and has no license yet. No permission to redistribute its own contents is granted by its presence on GitHub.
