# Spaces alpha test server

**Yes, Spaces alpha can be installed now for development.** This path uses the official Spaces alpha PDS image in a separate Docker container. It is for fictional accounts and synthetic records only. The [AT Protocol team warns](https://atproto.com/blog/atproto-spaces-alpha) that its schema can change without a clean migration and that it is not production software.

The lab script does not install Caddy, bind ports 80 or 443, change an existing PDS, or migrate an account. It creates its own named Docker volume and network. The PDS listens only at `127.0.0.1:31337` on the machine that runs it. The image is pinned to a digest pulled from the official `pds-spaces-alpha` tag on 16 November 2026, so it will not silently change when the tag moves.

```sh
bash install/spaces-alpha-lab.sh start
bash install/spaces-alpha-lab.sh smoke
bash install/spaces-alpha-lab.sh status
```

Docker and OpenSSL are required. The image pull requires internet access. The running container has a private Docker network but can make outbound requests, so keep real accounts and personal data out of it. A different local port can be chosen with `ODP_ALPHA_PORT=31338` before the first start. The lab does not expose a public hostname or join the public AT Protocol network. A future test client can connect from the same machine, or through an SSH tunnel to that loopback address on a separate test host.

To stop without deleting the synthetic data:

```sh
bash install/spaces-alpha-lab.sh stop
```

To remove the container and **discard its test data**:

```sh
bash install/spaces-alpha-lab.sh reset --confirm-discard-synthetic-data
```

This tests the Spaces-capable PDS. It does not yet install an Open Dating Protocol authority, index, client, or final profile Lexicons. Real users and real dating details must stay out of it. The [December beta plan](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) says alpha installations will not have a smooth migration to beta, so this lab is meant to be reset and rebuilt.

For a public host later, use a separate domain and deployment plan. This lab deliberately does not route through an existing reverse proxy or change any production service.
