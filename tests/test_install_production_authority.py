"""The AX41 overlay must refresh the Caddy snippet a restart reinstalls.

Godspeed's proxy runs the adapter as an ExecStartPre, and the adapter copies the
site snippet out of a persistent source under /opt. An installer that restarts
the proxy without refreshing that source silently reverts the live route to the
previous snippet, which is how the example did:web document route was lost.
"""

import importlib.util
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
INSTALLER = SELF_HOST / 'install-production-authority.sh'
INTEGRATIONS = SELF_HOST / 'integrations'
ADAPTER = INTEGRATIONS / 'godspeed-caddy-ask.py'
SNIPPET = INTEGRATIONS / 'pds.opendatingprotocol.com.caddy'
DROP_IN = INTEGRATIONS / 'godspeed-https-odp.conf'
PERSISTENT = '/opt/open-dating-protocol-pds/integrations'

SPEC = importlib.util.spec_from_file_location('godspeed_caddy_ask', ADAPTER)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def installer_text():
    return INSTALLER.read_text(encoding='utf-8')


def position(text, needle):
    index = text.find(needle)
    assert index != -1, needle
    return index


class ProductionAuthorityInstallerTests(unittest.TestCase):
    def test_shell_syntax(self):
        subprocess.run(['bash', '-n', str(INSTALLER)], check=True)

    def test_a_stale_installed_partners_file_is_refused(self):
        text = installer_text()
        self.assertGreater(text.index('elif [[ -e "$DATA/admission/partners.json" ]]'), text.index('"$DATA/admission/partners.json"\n'))
        self.assertIn('is missing; restore it or remove the installed copy on purpose.', text)

    def test_installs_the_snippet_as_the_persistent_source(self):
        text = installer_text()
        # $PDS is the path the drop-in and the adapter both read from.
        self.assertIn(f'PDS={PERSISTENT.rsplit("/", 1)[0]}\n', text)
        self.assertIn('install -d -m 0755 "$PDS/integrations"', text)
        for name in (SNIPPET.name, ADAPTER.name):
            self.assertIn(f'"$PDS/integrations/{name}"', text, name)

    def test_applies_the_snippet_before_validating_and_restarting(self):
        text = installer_text()
        copied = position(text, f'"$PDS/integrations/{SNIPPET.name}"')
        applied = position(text, f'python3 "$PDS/integrations/{ADAPTER.name}"')
        validated = position(text, 'validate --config "$caddy_file"')
        restarted = position(text, 'systemctl restart godspeed-https.service')
        self.assertLess(copied, applied)
        self.assertLess(applied, validated)
        self.assertLess(validated, restarted)

    def test_the_persistent_path_is_the_one_the_drop_in_runs(self):
        execstart = DROP_IN.read_text(encoding='utf-8')
        self.assertIn(f'{PERSISTENT}/{ADAPTER.name}', execstart)
        # The adapter reads its snippet from beside itself, so the two installed
        # names have to stay together in one directory.
        source = re.search(r'DEFAULT_SOURCE = Path\(__file__\)\.with_name\("([^"]+)"\)',
                           ADAPTER.read_text(encoding='utf-8'))
        self.assertIsNotNone(source)
        self.assertEqual(source.group(1), SNIPPET.name)

    def test_the_drop_in_limits_how_long_a_restart_waits(self):
        # Godspeed's own Caddyfile sets no grace period, so an open request would hold the restart for 90 s.
        self.assertRegex(DROP_IN.read_text(encoding='utf-8'), r'(?m)^TimeoutStopSec=(?:[5-9]|1[0-5])s$')

    def test_refreshes_the_drop_in_under_the_name_the_operator_gave_it(self):
        text = installer_text()
        start = position(text, "for drop_in in ")
        block = text[start:text.index('\n  done\n', start) + len('\n  done\n')]
        self.assertLess(start, position(text, 'systemctl restart godspeed-https.service'))
        with tempfile.TemporaryDirectory() as directory:
            own, other = Path(directory) / 'any-name.conf', Path(directory) / 'other.conf'
            own.write_text(f'[Service]\nExecStartPre=/usr/bin/python3 {PERSISTENT}/{ADAPTER.name}\n', encoding='utf-8')
            other.write_text('[Service]\nNice=5\n', encoding='utf-8')
            script = block.replace('/etc/systemd/system/godspeed-https.service.d', Path(directory).as_posix())
            subprocess.run(['bash', '-euc', script], env=dict(os.environ, SOURCE=ROOT.as_posix()), check=True)
            self.assertEqual(own.read_text(encoding='utf-8'), DROP_IN.read_text(encoding='utf-8'))
            self.assertEqual(other.read_text(encoding='utf-8'), '[Service]\nNice=5\n')
            self.assertEqual(sorted(p.name for p in Path(directory).iterdir()), ['any-name.conf', 'other.conf'])

    def test_applying_this_checkout_restores_the_example_document_route(self):
        stale = ('pds.opendatingprotocol.com, *.pds.opendatingprotocol.com {\n'
                 '  tls {\n    on_demand\n  }\n  reverse_proxy 127.0.0.1:31338\n}\n')
        with tempfile.TemporaryDirectory() as directory:
            caddyfile = Path(directory) / 'Caddyfile'
            site = Path(directory) / 'open-dating-protocol.caddy'
            caddyfile.write_text('{\n\tadmin off\n}\n\ngodspeed.example {\n\trespond ok\n}\n',
                                 encoding='utf-8')
            site.write_text(stale, encoding='utf-8')
            MODULE.apply(caddyfile, site, SNIPPET)
            served = site.read_text(encoding='utf-8')
        self.assertEqual(served, SNIPPET.read_text(encoding='utf-8'))
        self.assertIn('path /.well-known/did.json', served)
        self.assertIn('try_files {http.request.host}/did.json', served)
        self.assertIn('reverse_proxy 127.0.0.1:31338', served)


if __name__ == '__main__':
    unittest.main()
