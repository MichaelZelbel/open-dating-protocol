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
        receiver.prune(self.backups)
        self.assertEqual(list(self.backups.iterdir()), [])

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
        receiver.prune_all(self.backups)
        self.assertFalse(valid.exists())
        self.assertTrue(unrecognized.exists())


if __name__ == '__main__':
    unittest.main()
