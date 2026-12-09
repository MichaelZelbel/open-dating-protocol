import hashlib
import importlib.util
import io
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'offsite-receive.py'
spec = importlib.util.spec_from_file_location('odp_offsite_receive', SOURCE)
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class OffsiteReceiverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.backups = Path(self.temp.name)
        self.name = 'odp-pds-20261116T031500Z.tar.gz.age'
        self.data = b'ciphertext-only-fixture'
        self.digest = hashlib.sha256(self.data).hexdigest()

    def receive(self, data=None, digest=None, name=None):
        with patch.object(receiver, 'RESERVE', 0):
            receiver.receive(
                f'receive {name or self.name} {digest or self.digest}',
                io.BytesIO(self.data if data is None else data),
                self.backups,
            )

    def test_writes_ciphertext_once_and_accepts_idempotent_retry(self):
        self.receive()
        self.assertEqual((self.backups / self.name).read_bytes(), self.data)
        self.receive()
        self.assertEqual(len(list(self.backups.iterdir())), 1)

    def test_rejects_wrong_digest_without_leaving_partial_file(self):
        with self.assertRaises(SystemExit):
            self.receive(digest='0' * 64)
        self.assertEqual(list(self.backups.iterdir()), [])

    def test_rejects_existing_name_with_different_content(self):
        self.receive()
        with self.assertRaises(SystemExit):
            self.receive(digest=hashlib.sha256(b'other').hexdigest(), data=b'other')
        self.assertEqual((self.backups / self.name).read_bytes(), self.data)

    def test_rejects_commands_outside_receive_contract(self):
        with self.assertRaises(SystemExit):
            receiver.receive('rm -rf /', io.BytesIO(self.data), self.backups)
        with self.assertRaises(SystemExit):
            receiver.receive(f'receive ../{self.name} {self.digest}', io.BytesIO(self.data), self.backups)
        self.assertEqual(list(self.backups.iterdir()), [])

    def test_expiry_removes_ciphertext_after_thirty_days(self):
        self.receive()
        old = time.time() - 31 * 86400
        os.utime(self.backups / self.name, (old, old))
        with patch.object(receiver, 'MIN_KEPT_ARCHIVES', 0):
            receiver.prune(self.backups)
        self.assertEqual(list(self.backups.iterdir()), [])

    def make_archives(self, directory, ages_in_days):
        directory.mkdir(parents=True, exist_ok=True)
        names = []
        for index, age in enumerate(ages_in_days):
            name = f'odp-pds-202610{index + 1:02d}T031500Z.tar.gz.age'
            path = directory / name
            path.write_bytes(self.data)
            stamp = time.time() - age * 86400
            os.utime(path, (stamp, stamp))
            names.append(name)
        return names

    def test_expiry_keeps_the_newest_archives_even_when_all_are_old(self):
        names = self.make_archives(self.backups, [40, 41, 42, 43, 44, 45, 46, 47, 48, 49])
        receiver.prune(self.backups)
        self.assertEqual(sorted(path.name for path in self.backups.iterdir()), sorted(names[:receiver.MIN_KEPT_ARCHIVES]))

    def test_expiry_only_removes_old_archives_beyond_the_newest_kept(self):
        # three recent, the rest old: the newest seven stay (three recent plus four old)
        names = self.make_archives(self.backups, [1, 2, 3, 40, 41, 42, 43, 44, 45, 46])
        receiver.prune(self.backups)
        self.assertEqual(sorted(path.name for path in self.backups.iterdir()), sorted(names[:7]))
        # ten recent archives are all kept: age alone never removes them
        other = self.backups / 'peers' / 'open-meet'
        recent = self.make_archives(other, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
        receiver.prune_all(self.backups)
        self.assertEqual(sorted(path.name for path in other.iterdir()), sorted(recent))

    def test_each_peer_directory_keeps_its_own_newest_archives(self):
        first = self.backups / 'peers' / 'open-meet'
        second = self.backups / 'peers' / 'open-dating'
        old = [40, 41, 42, 43, 44, 45, 46, 47]
        kept_first = self.make_archives(first, old)
        self.make_archives(second, [1])
        receiver.prune_all(self.backups)
        self.assertEqual(len(list(first.iterdir())), 7)
        self.assertEqual(len(list(second.iterdir())), 1)
        self.assertNotIn(kept_first[-1], [path.name for path in first.iterdir()])

    def test_named_peers_can_upload_same_filename_to_separate_storage(self):
        for peer, payload in (('open-meet', b'first home'), ('open-dating', b'second home')):
            location = self.backups / 'peers' / peer
            location.mkdir(parents=True)
            with patch.object(receiver, 'RESERVE', 0):
                receiver.receive(f'receive {self.name} {hashlib.sha256(payload).hexdigest()}',
                                 io.BytesIO(payload), receiver.peer_directory(peer, self.backups))
            self.assertEqual((location / self.name).read_bytes(), payload)
        with self.assertRaises(SystemExit):
            receiver.peer_directory('../open-meet', self.backups)
        with self.assertRaises(SystemExit):
            receiver.peer_directory('missing-peer', self.backups)

    def test_expiry_preserves_unrecognized_directories_and_prunes_named_peers(self):
        valid = self.backups / 'peers' / 'open-meet' / self.name
        unrecognized = self.backups / 'peers' / 'other.backups' / self.name
        for path in (valid, unrecognized):
            path.parent.mkdir(parents=True)
            path.write_bytes(self.data)
            old = time.time() - 31 * 86400
            os.utime(path, (old, old))
        with patch.object(receiver, 'MIN_KEPT_ARCHIVES', 0):
            receiver.prune_all(self.backups)
        self.assertFalse(valid.exists())
        self.assertTrue(unrecognized.exists())


if __name__ == '__main__':
    unittest.main()
