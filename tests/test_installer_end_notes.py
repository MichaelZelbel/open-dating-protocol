"""The last lines of the installers: what they say about the public address and about the off-host backup."""
import http.server
import re
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path

SELF_HOST = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host'
HOME = (SELF_HOST / 'install-home.sh').read_text(encoding='utf-8')
SEED = (SELF_HOST / 'install-cherry-seed.sh').read_text(encoding='utf-8')


def public_check(text, variable):
    """The `if curl … fi` block that asks the public address, with its options as they are in the installer."""
    return re.search(r'^if curl [^\n]*"https://\$\{?' + variable + r'\}?.*?^fi\n', text, re.S | re.M).group(0)


class Quiet(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_):
        pass


class PublicAddressTests(unittest.TestCase):
    def test_a_proxy_that_needs_a_moment_after_its_restart_is_not_reported_as_down(self):
        for text, variable in ((HOME, 'ODP_PDS_HOST'), (SEED, 'CHERRY_SEED_DOMAIN')):
            with self.subTest(variable):
                server = http.server.HTTPServer(('127.0.0.1', 0), Quiet, bind_and_activate=False)
                server.server_bind()
                port = server.server_address[1]

                def start():
                    time.sleep(1.5)
                    server.server_activate()
                    server.serve_forever()

                threading.Thread(target=start, daemon=True).start()
                try:
                    script = f'{variable}=127.0.0.1:{port}\n' + public_check(text, variable).replace('https://', 'http://')
                    result = subprocess.run(['bash', '-euc', script], capture_output=True, text=True, check=True)
                finally:
                    server.shutdown()
                    server.server_close()
                self.assertIn('answers with a valid certificate', result.stdout)
                self.assertNotIn('does not answer yet', result.stdout)


class OffHostBackupNoteTests(unittest.TestCase):
    def note(self, *files):
        block = HOME[HOME.index("echo 'Still yours to do: "):]
        with tempfile.TemporaryDirectory() as directory:
            for name in files:
                path = Path(directory) / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('', encoding='utf-8')
            script = f'config={Path(directory).as_posix()}\n{block}'
            return subprocess.run(['bash', '-euo', 'pipefail', '-c', script], capture_output=True, text=True, check=True).stdout

    def test_asks_for_the_off_host_backup_only_while_there_is_none(self):
        self.assertIn('off-host encrypted backup', self.note())
        for name in ('offsite-backup.env', 'offsite-backup.d/second.env'):
            with self.subTest(name):
                output = self.note(name)
                self.assertNotIn('off-host', output)
                self.assertIn('password-reset email', output)


if __name__ == '__main__':
    unittest.main()
