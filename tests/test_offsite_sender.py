import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import time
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
                               .replace('/etc/open-dating-protocol/offsite-backup.d', str(self.root / 'offsite-backup.d'))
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
host = next(a for a in sys.argv if a.startswith('odp-offsite@')).split('@', 1)[1]
data = sys.stdin.buffer.read()
assert hashlib.sha256(data).hexdigest() == digest
if host.startswith('down.') and (root / 'down').exists():
    sys.exit(1)  # This destination is unreachable.
with (root / 'ssh-runs').open('a') as log:
    log.write(digest + '\n')
with (root / 'ssh-hosts').open('a') as log:
    log.write(host + '\n')
peer = root / ('peer' if host == 'peer.example' else 'peer-' + host)
peer.mkdir(exist_ok=True)
path = peer / name
if path.exists():
    assert path.read_bytes() == data
elif host == 'peer.example':
    path.write_bytes(data)
    sys.exit(255)  # The backup reached the peer, then the connection dropped.
else:
    path.write_bytes(data)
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

    def configure(self, host, path=None, recipient='age1disposable'):
        path = path or self.config
        path.parent.mkdir(exist_ok=True)
        path.write_text(f"""ODP_OFFSITE_RECIPIENT={recipient}
ODP_OFFSITE_HOST={host}
ODP_OFFSITE_USER=odp-offsite
ODP_OFFSITE_SSH_KEY={self.root / 'ssh-key'}
ODP_OFFSITE_KNOWN_HOSTS={self.root / 'known-hosts'}
""", encoding='utf-8')
        path.chmod(0o600)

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

    def test_pending_ciphertext_is_never_sent_to_a_different_peer_but_is_replaced(self):
        self.assertEqual(self.send().returncode, 255)
        old_digest = self.sha(self.state / 'offsite-pending' / 'archive.age')
        self.configure('new-peer.example')
        changed = self.send()
        self.assertEqual(changed.returncode, 0, changed.stderr)
        # One line says the old copy was dropped.
        self.assertEqual(changed.stdout.count('setting aside the waiting encrypted copy'), 1)
        # The old copy was encrypted for the old destination: it never reached the new one.
        runs = (self.root / 'ssh-runs').read_text().splitlines()
        self.assertEqual(runs[0], old_digest)
        self.assertEqual(len(runs), 2)
        self.assertNotEqual(runs[1], old_digest)
        self.assertEqual((self.root / 'ssh-hosts').read_text().split(), ['peer.example', 'new-peer.example'])
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\nrun\n')
        # A fresh copy was made from the local backup, which is untouched, and nothing is left waiting.
        self.assertTrue(self.archive.exists())
        self.assertFalse((self.state / 'offsite-pending').exists())
        self.assertEqual(sorted(p.name for p in self.state.glob('.offsite-*')), [])

    def test_a_delivered_archive_that_has_gone_stale_is_reported(self):
        self.configure('second.example')
        delivered = self.send()
        self.assertEqual(delivered.returncode, 0, delivered.stderr)
        stale = time.time() - 3 * 60 * 60
        os.utime(self.archive, (stale, stale))

        failed = self.send()
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('Latest local backup is stale', failed.stderr)
        self.assertEqual((self.root / 'ssh-hosts').read_text().split(), ['second.example'])
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\n')

    def test_the_old_copy_is_kept_aside_until_a_fresh_one_is_accepted_and_never_piles_up(self):
        self.assertEqual(self.send().returncode, 255)
        old_digest = self.sha(self.state / 'offsite-pending' / 'archive.age')
        aside = self.state / 'offsite-superseded'
        # the destination changes to one that is unreachable: the new transfer fails
        self.configure('down.example')
        (self.root / 'down').write_text('', encoding='utf-8')
        failed = self.send()
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(self.sha(aside / 'archive.age'), old_digest, 'the old copy is moved aside, not deleted')
        pending = self.state / 'offsite-pending'
        self.assertTrue(pending.exists(), 'a fresh copy for the new destination is waiting')
        self.assertNotEqual(self.sha(pending / 'archive.age'), old_digest)
        # a further change while the transfer keeps failing replaces the copy aside: one directory, not a pile
        self.configure('down.second-example')
        self.assertNotEqual(self.send().returncode, 0)
        self.assertEqual(sorted(p.name for p in self.state.iterdir() if p.name.startswith('offsite-superseded')), ['offsite-superseded'])
        self.assertEqual(sorted(p.name for p in self.state.glob('.offsite-*')), [])
        # a destination that works accepts a fresh copy, and only then is the copy aside deleted
        self.configure('new-peer.example')
        accepted = self.send()
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertFalse(aside.exists())
        self.assertFalse(pending.exists())
        runs = (self.root / 'ssh-runs').read_text().splitlines()
        self.assertEqual(runs.count(old_digest), 1, 'the old copy was sent once, to the old destination, and never again')
        self.assertEqual((self.root / 'ssh-hosts').read_text().split(), ['peer.example', 'new-peer.example'])

    def test_a_damaged_pending_record_is_still_refused(self):
        self.assertEqual(self.send().returncode, 255)
        (self.state / 'offsite-pending' / 'delivery').write_text('garbage\n', encoding='utf-8')
        refused = self.send()
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('damaged', refused.stderr)
        self.assertEqual((self.root / 'ssh-runs').read_text().count('\n'), 1)
        self.assertTrue((self.state / 'offsite-pending' / 'archive.age').exists())

    def test_a_pending_copy_for_the_same_destination_is_kept(self):
        self.assertEqual(self.send().returncode, 255)
        digest = self.sha(self.state / 'offsite-pending' / 'archive.age')
        again = self.send()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertNotIn('setting aside', again.stdout)
        self.assertEqual((self.root / 'ssh-runs').read_text().splitlines(), [digest, digest])
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\n')

    def extra(self, name, host, recipient='age1second'):
        self.configure(host, self.root / 'offsite-backup.d' / f'{name}.env', recipient)

    def test_several_destinations_each_get_their_own_ciphertext_and_receipt(self):
        # The main destination in this fixture drops its connection after storing, so use it only
        # as the primary and let the second destination prove independence from it.
        self.assertEqual(self.send().returncode, 255)
        self.extra('second', 'second.example')
        mixed = self.send()
        # The main one finishes on the retry; the new one is sent in the same run.
        self.assertEqual(mixed.returncode, 0, mixed.stderr)
        main = self.peer / (self.archive.name + '.age')
        second = self.root / 'peer-second.example' / (self.archive.name + '.age')
        self.assertTrue(main.exists() and second.exists())
        self.assertEqual(self.sha(second), (self.state / 'offsite-last-receipt.second').read_text().split()[0])
        self.assertEqual((self.state / 'offsite-last-receipt').read_text().split()[1], main.name)
        for name in ('offsite-last-success', 'offsite-last-success.second'):
            self.assertTrue((self.state / name).read_text().strip().isdigit(), name)
        self.assertFalse((self.state / 'offsite-pending').exists())
        self.assertFalse((self.state / 'offsite-pending.second').exists())
        # Two recipients means two separate encryptions, not one ciphertext copied twice.
        self.assertNotEqual(self.sha(main), self.sha(second))
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\n' * 2)

    def test_an_unreachable_destination_does_not_stop_the_others_and_is_retried_alone(self):
        self.configure('down.example')
        (self.root / 'down').write_text('')
        self.extra('second', 'second.example')
        failed = self.send()
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('failed', failed.stderr)
        delivered = self.root / 'peer-second.example' / (self.archive.name + '.age')
        self.assertTrue(delivered.exists(), 'the reachable destination was skipped')
        self.assertTrue((self.state / 'offsite-pending' / 'archive.age').exists())
        self.assertFalse((self.state / 'offsite-pending.second').exists())
        self.assertFalse((self.state / 'offsite-last-success').exists())
        self.assertTrue((self.state / 'offsite-last-success.second').exists())

        (self.root / 'down').unlink()
        again = self.send()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn('already accepted', again.stdout)
        self.assertTrue((self.root / 'peer-down.example' / (self.archive.name + '.age')).exists())
        self.assertTrue((self.state / 'offsite-last-success').exists())
        self.assertEqual((self.root / 'age-runs').read_bytes(), b'run\n' * 2)
        self.assertEqual((self.root / 'ssh-hosts').read_text().split().count('second.example'), 1)

    def test_extra_destination_alone_is_enough(self):
        self.config.unlink()
        self.extra('second', 'second.example')
        result = self.send()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.root / 'peer-second.example' / (self.archive.name + '.age')).exists())

    def test_a_badly_named_destination_file_is_reported_but_does_not_stop_the_others(self):
        self.configure('peer.example')
        self.configure('second.example', self.root / 'offsite-backup.d' / 'Bad Name.env')
        result = self.send()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Invalid destination file', result.stderr)
        self.assertTrue((self.state / 'offsite-pending' / 'archive.age').exists() or (self.state / 'offsite-last-success').exists())
        self.assertTrue((self.peer / (self.archive.name + '.age')).exists(), 'the main destination was skipped')

    def test_no_destination_is_an_error(self):
        self.config.unlink()
        result = self.send()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Missing', result.stderr)


INSTALLER = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'install-offsite-sender.sh'


@unittest.skipIf(os.name == 'nt', 'The backup sender installer uses Linux shell tools')
class OffsiteSenderInstallerTests(unittest.TestCase):
    """Runs the real installer against a private root with stand-ins for root-only tools."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.config = self.root / 'etc'
        self.pds = self.root / 'opt'
        self.units = self.root / 'units'
        self.tools = self.root / 'bin'
        for path in (self.config, self.pds, self.units, self.tools):
            path.mkdir()
        source = self.root / 'source'
        (source / 'systemd').mkdir(parents=True)
        for name in ('offsite-send.sh', 'health.sh', 'odp-alert.py'):
            (source / name).write_text('#!/bin/sh\n', encoding='utf-8')
        for name in ('odp-pds-offsite.service', 'odp-pds-offsite.timer', 'odp-alert@.service'):
            (source / 'systemd' / name).write_text('[Unit]\n', encoding='utf-8')
        text = (INSTALLER.read_text(encoding='utf-8')
                .replace('/etc/open-dating-protocol', str(self.config))
                .replace('/opt/open-dating-protocol-pds', str(self.pds))
                .replace('/etc/systemd/system/', f'{self.units}/')
                .replace('"${EUID:-$(id -u)}" -eq 0', '1 -eq 1')
                .replace(' -o root -g root', ''))
        self.installer = source / 'install-offsite-sender.sh'
        self.installer.write_text(text, encoding='utf-8')
        for name in ('age', 'systemctl'):
            stand_in = self.tools / name
            stand_in.write_text('#!/bin/sh\nexit 0\n', encoding='utf-8')
            stand_in.chmod(0o700)
        self.env = dict(os.environ, PATH=f'{self.tools}:{os.environ["PATH"]}')
        self.known = self.root / 'known-hosts'
        self.known.write_text('second.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDisposableKey\n', encoding='utf-8')
        self.recipient = 'age1' + 'q' * 58

    def run_installer(self, *args):
        return subprocess.run(['bash', str(self.installer), *args], env=self.env, capture_output=True, text=True, check=False)

    def test_a_named_destination_uses_its_own_key_host_key_and_file(self):
        prepared = self.run_installer('--name', 'second', '--prepare-key')
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        self.assertTrue((self.config / 'offsite-ssh-second.pub').exists())
        self.assertFalse((self.config / 'offsite-ssh').exists())
        installed = self.run_installer('--name', 'second', '--recipient', self.recipient,
                                       '--host', 'second.example', '--host-key-file', str(self.known))
        self.assertEqual(installed.returncode, 0, installed.stderr)
        extra = self.config / 'offsite-backup.d'
        self.assertEqual(extra.stat().st_mode & 0o777, 0o700)
        env_file = extra / 'second.env'
        self.assertEqual(env_file.stat().st_mode & 0o777, 0o600)
        text = env_file.read_text()
        self.assertIn(f'ODP_OFFSITE_SSH_KEY={self.config}/offsite-ssh-second\n', text)
        self.assertIn(f'ODP_OFFSITE_KNOWN_HOSTS={self.config}/offsite-known-hosts-second\n', text)
        self.assertTrue((self.config / 'offsite-known-hosts-second').exists())
        self.assertFalse((self.config / 'offsite-backup.env').exists(), 'the main destination must stay untouched')

    def test_the_main_destination_keeps_its_original_names(self):
        installed = self.run_installer('--recipient', self.recipient, '--host', 'second.example', '--host-key-file', str(self.known))
        self.assertEqual(installed.returncode, 0, installed.stderr)
        text = (self.config / 'offsite-backup.env').read_text()
        self.assertIn(f'ODP_OFFSITE_SSH_KEY={self.config}/offsite-ssh\n', text)
        self.assertIn(f'ODP_OFFSITE_KNOWN_HOSTS={self.config}/offsite-known-hosts\n', text)
        self.assertFalse((self.config / 'offsite-backup.d').exists())
