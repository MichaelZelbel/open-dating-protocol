import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SOURCE = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'offsite-send.sh'


@unittest.skipIf(os.name == 'nt', 'The backup sender uses Linux shell tools')
class OffsiteSenderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.backups = self.root / 'backups'
        self.state = self.root / 'state'
        self.tools = self.root / 'bin'
        self.peer = self.root / 'peer'
        for path in (self.backups, self.state, self.tools, self.peer):
            path.mkdir()
        self.archive = self.backups / 'odp-pds-20261116T031500Z.tar.gz'
        self.archive.write_bytes(b'fictional local snapshot')
        self.archive.with_suffix('.gz.sha256').write_text(
            f'{self.sha(self.archive)}  {self.archive.name}\n', encoding='utf-8'
        )
        self.config = self.root / 'offsite.env'
        self.configure('peer.example')
        for path in ('ssh-key', 'known-hosts'):
            (self.root / path).write_text('synthetic test fixture', encoding='utf-8')
        self.sender = self.root / 'offsite-send.sh'
        self.sender.write_text(SOURCE.read_text(encoding='utf-8')
                               .replace('/etc/open-dating-protocol/offsite-backup.env', str(self.config))
                               .replace('/var/backups/open-dating-protocol', str(self.backups))
                               .replace('/var/lib/open-dating-protocol', str(self.state))
                               .replace('/run/odp-offsite-backup.lock', str(self.root / 'backup.lock')), encoding='utf-8')
        self.standin('age', r"""
import os, secrets, sys
from pathlib import Path
root = Path(os.environ['ODP_SENDER_TEST_ROOT'])
with (root / 'age-runs').open('ab') as log:
    log.write(b'run\n')
Path(sys.argv[sys.argv.index('--output') + 1]).write_bytes(
    secrets.token_bytes(32) + Path(sys.argv[-1]).read_bytes()
)
""")
        self.standin('ssh', r"""
import hashlib, os, sys
from pathlib import Path
root = Path(os.environ['ODP_SENDER_TEST_ROOT'])
verb, name, digest = sys.argv[-1].split()
assert verb == 'receive'
data = sys.stdin.buffer.read()
assert hashlib.sha256(data).hexdigest() == digest
with (root / 'ssh-runs').open('a') as log:
    log.write(digest + '\n')
path = root / 'peer' / name
if path.exists():
    assert path.read_bytes() == data
else:
    path.write_bytes(data)
    sys.exit(255)  # The backup reached the peer, then the connection dropped.
""")
        self.env = dict(os.environ, ODP_SENDER_TEST_ROOT=str(self.root),
                        PATH=f'{self.tools}:{os.environ["PATH"]}')

    @staticmethod
    def sha(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def standin(self, name, source):
        path = self.tools / name
        path.write_text('#!/usr/bin/env python3\n' + source, encoding='utf-8')
        path.chmod(0o700)

    def configure(self, host):
        self.config.write_text(f"""ODP_OFFSITE_RECIPIENT=age1disposable
ODP_OFFSITE_HOST={host}
ODP_OFFSITE_USER=odp-offsite
ODP_OFFSITE_SSH_KEY={self.root / 'ssh-key'}
ODP_OFFSITE_KNOWN_HOSTS={self.root / 'known-hosts'}
""", encoding='utf-8')
        self.config.chmod(0o600)

    def send(self):
        return subprocess.run(['bash', str(self.sender)], env=self.env, capture_output=True, text=True, check=False)

    def test_lost_ack_retries_exact_ciphertext_until_receipt_is_retained(self):
        failure = self.send()
        self.assertEqual(failure.returncode, 255, failure.stderr)
        pending = self.state / 'offsite-pending'
        ciphertext = self.peer / (self.archive.name + '.age')
        expected = self.sha(ciphertext)
        self.assertEqual(self.sha(pending / 'archive.age'), expected)
        self.assertEqual(pending.stat().st_mode & 0o777, 0o700)
        receipt = self.state / 'offsite-last-receipt'
        self.assertFalse(receipt.exists())

        # Retention may remove the plaintext snapshot before a retry can run.
        saved = self.archive.read_bytes()
        self.archive.unlink()
        retried = self.send()
        self.assertEqual(retried.returncode, 0, retried.stderr)
        self.assertEqual((self.root / 'ssh-runs').read_text().splitlines(), [expected, expected])
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\n')
        self.assertEqual(receipt.read_text().split(), [expected, ciphertext.name])
        self.assertFalse(pending.exists())

        self.archive.write_bytes(saved)
        repeated = self.send()
        self.assertEqual(repeated.returncode, 0, repeated.stderr)
        self.assertIn('already accepted', repeated.stdout)
        self.assertEqual((self.root / 'ssh-runs').read_text().splitlines(), [expected, expected])

    def test_pending_ciphertext_cannot_be_sent_to_a_different_peer(self):
        self.assertEqual(self.send().returncode, 255)
        self.configure('new-peer.example')
        changed_route = self.send()
        self.assertNotEqual(changed_route.returncode, 0)
        self.assertIn('different peer or recipient', changed_route.stderr)
        self.assertEqual((self.root / 'ssh-runs').read_text().count('\n'), 1)
        self.assertTrue((self.state / 'offsite-pending' / 'archive.age').exists())
