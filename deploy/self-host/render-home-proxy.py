#!/usr/bin/env python3
"""Render a dedicated Caddy service for an otherwise fresh ODP host."""

import os
from pathlib import Path
import sys

config = Path(sys.argv[1])
pds = os.environ['ODP_PDS_HOST']
accounts = os.environ['ODP_ACCOUNTS_HOST']
contact = os.environ['ODP_CONTACT_EMAIL']
port = os.environ['ODP_PDS_PORT']
caddy = os.environ['ODP_CADDY_BIN']
data = Path('/var/lib/open-dating-protocol/caddy')
# Optional fictional example identities are did:web, so this home publishes their
# documents itself. Any other request on these names still goes to the PDS.
EXAMPLE_DOCS = '/var/lib/open-dating-protocol/examples/did'

# A restart ends requests that are still open after five seconds. Without a limit Caddy waits for the last one and
# answers nobody meanwhile, so one unfinished upload would keep the home offline until systemd kills Caddy after 90 seconds.
(config / 'Caddyfile').write_text(f'''{{
  admin off
  grace_period 5s
  email {contact}
  on_demand_tls {{
    ask http://127.0.0.1:31340/
  }}
}}

{pds}, *.{pds} {{
  tls {{
    on_demand
  }}
  @odp_example_did {{
    path /.well-known/did.json
    file {{
      root {EXAMPLE_DOCS}
      try_files {{http.request.host}}/did.json
    }}
  }}
  handle @odp_example_did {{
    root * {EXAMPLE_DOCS}
    rewrite * /{{http.request.host}}/did.json
    header Content-Type application/did+ld+json
    header Cache-Control no-store
    file_server
  }}
  # Caddy's path match is exact, but the PDS also answers a trailing slash, so both forms are blocked.
  @odp_public_blob path /xrpc/com.atproto.sync.getBlob /xrpc/com.atproto.sync.getBlob/*
  handle @odp_public_blob {{
    respond "Not found" 404
  }}
  handle {{
    reverse_proxy 127.0.0.1:{port}
  }}
}}

{accounts} {{
  # A home that is another home's standby (docs/STANDBY-HOME.md) answers /v1/standby/* from its own service. The
  # route is part of every home, so a rerun of the installer, which writes this file again, never loses it.
  handle /v1/standby/* {{
    reverse_proxy 127.0.0.1:31360
  }}
  handle {{
    reverse_proxy 127.0.0.1:31342
  }}
}}

# Sites of apps installed beside this home (install-cherry-seed.sh writes one file each).
import {config}/sites/*.caddy
''')
(config / 'sites').mkdir(mode=0o755, exist_ok=True)
(config / 'Caddyfile').chmod(0o644)
(config / 'odp-caddy.service').write_text(f'''[Unit]
Description=Open Dating Protocol HTTPS and account handle proxy
After=network-online.target odp-pds-tls-ask.service
Wants=network-online.target

[Service]
Type=simple
User=odp-caddy
Group=odp-caddy
Environment=XDG_DATA_HOME={data}
Environment=XDG_CONFIG_HOME={data}
ExecStart={caddy} run --config {config / 'Caddyfile'} --adapter caddyfile
Restart=on-failure
RestartSec=3s
TimeoutStopSec=10s
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths={data}

[Install]
WantedBy=multi-user.target
''')
(config / 'odp-caddy.service').chmod(0o644)
