# Spaces lab

**Yes, the Spaces public beta can be installed now for development.** This path uses the stock Bluesky PDS image (the `0.4.x` distribution with `@atproto/pds` 0.6.x, released 30 November 2026) in a separate Docker container. It is for fictional accounts and synthetic records only. Spaces has been in public beta since 1 December 2026 ([announcement](https://atproto.com/blog/the-spaces-public-beta-is-now-live)). It is a beta: Bluesky has announced no date for leaving it and expects rough edges, and the data in a space is protected by access control on the hosts that serve it, not by end-to-end encryption. Treat the lab as disposable.

The lab script does not install Caddy, bind ports 80 or 443, change an existing PDS, or migrate an account. It creates its own volumes and internal Docker network. The PDS, local PLC directory, and database have no internet route. A narrow bridge exposes only the PDS at `127.0.0.1:31337` on the machine that runs it. The PDS image is pinned to a digest (the one the `0.4`, `0.4.600` and `latest` tags named on 3 December 2026) and prints its version on `smoke`. The PLC image is built from a pinned commit of the official PLC source. The lab allows 16 MiB blob uploads for the short-video draft.

A Space is addressed in the beta form `at:space/{authorityDid}/{type}/{skey}`, and a record in it as `at:space/{authorityDid}/{type}/{skey}/{authorDid}/{collection}/{rkey}`. The lab sets `PDS_SPACES_MIGRATION=enabled`, so the PDS gives every account an encryption key (`#atproto_kem`) and publishes it to the account's identity document in the lab's own PLC directory; `smoke` shows the migration's progress from the PDS health answer.

```sh
bash install/spaces-lab.sh start
bash install/spaces-lab.sh smoke
bash install/spaces-lab.sh status
```

(The earlier name `install/spaces-alpha-lab.sh` still works; it only calls the script above.)

Docker, OpenSSL, curl, and Python 3 are required. Image pulls and the pinned PLC source build require internet access before the internal network starts. A different local port can be chosen with `ODP_LAB_PORT=31338` before the first start. The lab does not expose a public hostname or use the public PLC directory. A future test client can connect from the same machine, or through an SSH tunnel to that loopback address on a separate test host.

To load ten deliberately different fictional profiles, one listing per account, abstract test images, and one synthetic MP4 video into an Open Dating Protocol Space, run:

```sh
bash install/spaces-lab.sh seed-check
bash install/spaces-lab.sh seed
bash install/spaces-lab.sh exercise
```

The first fictional account owns the test Space; the other nine join it. Every profile and listing carries `"example": true`, an `Example: ` display name and a `Fictional example: ` headline, so a client cannot mistake one for a real person. The same fixtures also load into a production home through a separate command, described in the [complete home guide](../deploy/self-host/FULL-HOME.md#optional-ten-fictional-example-identities); that one creates `did:web` identities and makes no PLC write at all, while this lab uses `did:plc` entries in its own isolated PLC directory. This is optional and repeatable: a second run writes no duplicate records. The command refuses a public endpoint, a changed lab container, outbound network access, a lab with less than a 16 MiB blob limit, or any account outside its ten test accounts. It creates no real-looking faces, and it never writes to `pds.opendatingprotocol.com` or any durable installation. The source profiles are in [`fixtures/demo-profiles.json`](../fixtures/demo-profiles.json); the video is a generated test pattern in [`fixtures/demo-clip.mp4`](../fixtures/demo-clip.mp4). A safe lab created by an older installer needs to be reset and restarted to adopt the video upload setting or the beta image; reset discards its synthetic data.

After seeding, `lab/space-config.json` contains the local PDS URL, the exact Space URI, authority DID, and two member handles for a test client. It contains no passwords or tokens and is git-ignored. The `exercise` command uses those two fictional accounts to check private reads, profile discovery, listing create/update/delete, and removal from the repo listing. It removes its temporary listing even if a check fails. It also reports whether the PDS permits a member bearer token to read another member's repo. A cross-member read that requires a Space credential is an expected result, not a pass for cross-host sync.

To stop without deleting the synthetic data:

```sh
bash install/spaces-lab.sh stop
```

To remove the container and **discard its test data**:

```sh
bash install/spaces-lab.sh reset --confirm-discard-synthetic-data
```

This tests the Spaces-capable PDS. The optional seed command adds one fictional Space authority and draft profile data, but no index, client, or published final profile Lexicons. Real users and real dating details must stay out of it.

For a public host later, use a separate domain and deployment plan. This lab deliberately does not route through an existing reverse proxy or change any production service.

## History

The lab first ran on the Spaces alpha image (November 2026), whose Space addresses started with `at://`, then the authority, then the word `space`. Bluesky said alpha installations would not migrate smoothly to the beta and that the alpha will be shut down; this repository moved to the beta on 3 December 2026.

An earlier lab version mistakenly used the public PLC directory. A test run created ten synthetic DID entries there before this was found. Those entries contain no real user information. On 16 November 2026, all ten were [deactivated with signed tombstones](https://github.com/did-method-plc/did-method-plc/blob/main/website/spec/v0.1/did-plc.md#did-deactivation), and each no longer resolves as an active DID. The PLC audit log permanently retains the original operations and tombstones. The older lab remains stopped with its data and keys intact during the 72-hour recovery window. This version uses a new, isolated lab and refuses the old one.
