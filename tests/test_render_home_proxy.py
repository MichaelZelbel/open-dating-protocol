import os
from pathlib import Path
import re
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
            self.assertIn(f'import {directory}/sites/*.caddy', caddy)
            self.assertTrue((Path(directory) / 'sites').is_dir())
            self.assertIn('ExecStart=/usr/bin/caddy run', service)

    def test_a_restart_does_not_wait_for_visitors_that_never_finish(self):
        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ,
                       ODP_PDS_HOST='pds.example.org',
                       ODP_ACCOUNTS_HOST='accounts.example.org',
                       ODP_CONTACT_EMAIL='admin@example.org',
                       ODP_PDS_PORT='31338',
                       ODP_CADDY_BIN='/usr/bin/caddy')
            subprocess.run([sys.executable, str(RENDER), directory], env=env, check=True)
            options = (Path(directory) / 'Caddyfile').read_text().split('\n}\n', 1)[0]
            service = (Path(directory) / 'odp-caddy.service').read_text()
        # Without a limit Caddy refuses new visitors until the last open request ends, or systemd kills it after 90 s.
        grace = int(re.search(r'^  grace_period (\d+)s$', options, re.M).group(1))
        stop = int(re.search(r'^TimeoutStopSec=(\d+)s$', service, re.M).group(1))
        self.assertLessEqual(grace, 5)
        self.assertLess(grace, stop)
        self.assertLessEqual(stop, 15)

    def test_home_publishes_prepared_example_did_documents_and_proxies_the_rest(self):
        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ,
                       ODP_PDS_HOST='pds.example.org',
                       ODP_ACCOUNTS_HOST='accounts.example.org',
                       ODP_CONTACT_EMAIL='admin@example.org',
                       ODP_PDS_PORT='31338',
                       ODP_CADDY_BIN='/usr/bin/caddy')
            subprocess.run([sys.executable, str(RENDER), directory], env=env, check=True)
            caddy = (Path(directory) / 'Caddyfile').read_text()
            site = caddy.split('pds.example.org, *.pds.example.org {', 1)[1].split('\n}\n', 1)[0]
            # The document route matches only when the file is already there, so a
            # home with no examples loaded behaves exactly as before.
            self.assertIn('path /.well-known/did.json', site)
            self.assertIn('try_files {http.request.host}/did.json', site)
            self.assertIn('root /var/lib/open-dating-protocol/examples/did', site)
            self.assertIn('header Content-Type application/did+ld+json', site)
            self.assertIn('handle @odp_example_did {', site)
            # The PDS's unauthenticated blob endpoint stays blocked on every home.
            self.assertIn('@odp_public_blob path /xrpc/com.atproto.sync.getBlob /xrpc/com.atproto.sync.getBlob/*', site)
            self.assertIn('handle @odp_public_blob {\n    respond "Not found" 404\n  }', site)
            self.assertIn('handle {\n    reverse_proxy 127.0.0.1:31338\n  }', site)
            self.assertNotIn('/etc/open-dating-protocol', site)

    def test_the_two_proxy_layouts_publish_the_same_document_route(self):
        snippet = (ROOT / 'deploy' / 'self-host' / 'integrations'
                   / 'pds.opendatingprotocol.com.caddy').read_text()
        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ,
                       ODP_PDS_HOST='pds.opendatingprotocol.com',
                       ODP_ACCOUNTS_HOST='accounts.opendatingprotocol.com',
                       ODP_CONTACT_EMAIL='admin@opendatingprotocol.com',
                       ODP_PDS_PORT='31338',
                       ODP_CADDY_BIN='/usr/bin/caddy')
            subprocess.run([sys.executable, str(RENDER), directory], env=env, check=True)
            caddy = (Path(directory) / 'Caddyfile').read_text()
        for directive in ('path /.well-known/did.json',
                          'try_files {http.request.host}/did.json',
                          'root /var/lib/open-dating-protocol/examples/did',
                          'path /xrpc/com.atproto.sync.getBlob /xrpc/com.atproto.sync.getBlob/*',
                          'reverse_proxy 127.0.0.1:31338'):
            self.assertIn(directive, snippet, directive)
            self.assertIn(directive, caddy, directive)


if __name__ == '__main__':
    unittest.main()
