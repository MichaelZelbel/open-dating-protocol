import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
RENDER = ROOT / 'deploy' / 'self-host' / 'render-home-proxy.py'


class HomeProxyTests(unittest.TestCase):
    def test_independent_home_routes_and_tls_permission_check(self):
        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ,
                       ODP_PDS_HOST='pds.example.org',
                       ODP_ACCOUNTS_HOST='accounts.example.org',
                       ODP_CONTACT_EMAIL='admin@example.org',
                       ODP_PDS_PORT='31338',
                       ODP_CADDY_BIN='/usr/bin/caddy')
            subprocess.run([sys.executable, str(RENDER), directory], env=env, check=True)
            caddy = (Path(directory) / 'Caddyfile').read_text()
            service = (Path(directory) / 'odp-caddy.service').read_text()
            self.assertIn('pds.example.org, *.pds.example.org', caddy)
            self.assertIn('accounts.example.org', caddy)
            self.assertIn('ask http://127.0.0.1:31340/', caddy)
            self.assertIn('reverse_proxy 127.0.0.1:31338', caddy)
            self.assertNotIn('cherishly', caddy.lower())
            self.assertIn('ExecStart=/usr/bin/caddy run', service)


if __name__ == '__main__':
    unittest.main()
