# Host an AT Protocol account server

This guide installs a **standard Personal Data Server (PDS)**. It does not install a dating app. A PDS can join the existing AT Protocol network now. A Spaces-capable PDS can also host a space and basic access rules, but the dating profile format and client work are still drafts.

## What the server needs

The [official PDS guide](https://github.com/bluesky-social/pds#self-hosting-a-pds) calls for Ubuntu 22.04, 24.04, or 26.04, or Debian 11, 12, or 13; a public IPv4 address; a public domain name; and inbound TCP ports 80 and 443. The reference setup expects those ports to be free and uses Caddy for HTTPS. The official recommendation is at least 1 GB RAM, one CPU core, and 20 GB SSD for a small host.

For a home server, point both the server name and a wildcard DNS record at the home's public IPv4 address. Forward ports 80 and 443 from the router to that server. If the connection uses carrier-grade NAT or blocks inbound traffic, the standard install cannot be reached directly; a VPS with public IPv4 is the simpler pilot. Do not open the server before deciding how you will back up its `/pds` data and keys.

Example DNS, replacing `pds.example.org` and the address with your own:

| Name | Type | Value |
| --- | --- | --- |
| `pds.example.org` | A | your public IPv4 |
| `*.pds.example.org` | A | your public IPv4 |

## Install

Copy or clone this private repository onto the Linux server, then run:

```sh
bash install/install-pds.sh --check
bash install/install-pds.sh --verify-source
bash install/install-pds.sh --install
```

The wrapper verifies SHA-256 hashes for the official installer, Compose template, and `pdsadmin` scripts from one reviewed upstream commit. The installer uses the verified files and installs the `pdsadmin` command bundle under `/usr/local/lib/odp-pdsadmin`. It asks for the public domain and email addresses, and can create an account. It installs Docker, the PDS, Caddy, and a system service as needed.

Container image tags follow upstream updates. `pdsadmin update` pulls those images using the verified Compose template. A new Compose template or set of administration scripts needs a reviewed wrapper update.

The wrapper refuses an existing `/pds` directory or `pds.service`; it is for a first install, not an update. Keep the administrator secrets and account recovery material out of this repository.

## Connect to the existing network

There is no separate Open Dating Protocol network to register with. A publicly reachable standard PDS federates with the AT Protocol network. After installation:

1. Check `https://pds.example.org/xrpc/_health` from outside the home network. It should return a JSON version.
2. Confirm that HTTPS and the repository WebSocket work. The [official guide](https://github.com/bluesky-social/pds#verifying-that-your-pds-is-online-and-accessible) gives the WebSocket check.
3. Create an account on the PDS, or migrate an existing account using the [official migration guide](https://atproto.com/guides/account-migration). Never wipe a live PDS and recreate its accounts as an update.
4. Keep the PDS current with the [official update path](https://github.com/bluesky-social/pds#updating-your-pds) and back up `/pds`.

This gives a user a choice of AT Protocol host. It does **not** yet let Cherishly or another dating client read a private Open Dating Protocol profile. That requires a completed record format and a client that uses Spaces. A PDS can handle a basic space's access and raw writer list; richer search is up to each app.

## Two-host pilot

The intended pilot is two PDS hosts operated independently, each with its own domain, administrator, backups, and account users. One may be offered under a neutral Open Dating Protocol brand; the other should have a separate operator. Cherishly should accept accounts from both and from other compatible PDS hosts.

The first pilot host is live at `pds.opendatingprotocol.com` on the Spaces public beta image. A second independently operated host has not been installed. Installing two copies of the PDS alone does not make a working dating app. The pilot must prove account portability, access to the same profile from two clients, and what happens when one host goes away before any resilience claim is made.

If the dating space or an app's search depends on one operator, that operator needs a recovery plan. Two PDS hosts alone do not remove every possible single point of failure.

## Spaces timing

Spaces moved from alpha to public beta on 1 December 2026 ([announcement](https://atproto.com/blog/the-spaces-public-beta-is-now-live)). The stock PDS (`ghcr.io/bluesky-social/pds`, the `0.4.x` distribution with `@atproto/pds` 0.6.x) now carries Spaces support, and the homes of this protocol run it. Spaces is a beta: Bluesky has announced no date for leaving it, and a Space's data is protected by access control, not end-to-end encryption. The [earlier notice of 13 November 2026](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) warned against keeping production data on the alpha PDS, which will not migrate smoothly and is being shut down; never point real dating profiles at it.
