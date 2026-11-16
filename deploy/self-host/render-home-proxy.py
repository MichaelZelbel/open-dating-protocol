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

(config / 'Caddyfile').write_text(f'''{{
  admin off
  email {contact}
  on_demand_tls {{
    ask http://127.0.0.1:31340/
  }}
}}

{pds}, *.{pds} {{
  tls {{
    on_demand
  }}
  reverse_proxy 127.0.0.1:{port}
}}

{accounts} {{
  reverse_proxy 127.0.0.1:31342
}}
''')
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
