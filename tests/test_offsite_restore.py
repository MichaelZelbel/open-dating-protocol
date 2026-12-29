import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'verify-offsite.py'
spec = importlib.util.spec_from_file_location('odp_verify_offsite', SOURCE)
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)

HOST = 'pds.example.org'


def example_state(count=10, **overrides):
    accounts = []
    for index in range(1, count + 1):
        identifier = f'{index:02d}'
        accounts.append({
            'id': identifier,
            'did': f'did:web:demo-{identifier}.{HOST}',
            'handle': f'demo-{identifier}.{HOST}',
            'email': f'demo-{identifier}@examples.{HOST}',
            'password': f'password-{identifier}',
            'initialPublicKey': f'did:key:zPublic{identifier}',
            'initialPrivateKeyHex': 'ab' * 32,
            **overrides,
        })
    return {'version': 1, 'host': HOST, 'spaceUri': f'at:space/did:web:authority.{HOST}/com.opendatingprotocol.datingSpace/main',
            'fixtureDigest': 'cd' * 32, 'accounts': accounts}


class OffsiteRestoreTests(unittest.TestCase):
    """What a restored archive must contain for the home to come back whole."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.restored = Path(self.temp.name) / 'restored'
        for name in ('pds', 'admission'):
            self.write_database(self.restored / name / 'state.sqlite')
        config = self.restored / 'open-dating-protocol'
        config.mkdir()
        for name in ('pds.env', 'deploy.env', 'authority.env', 'admission.env'):
            (config / name).write_text('KEY=value\n', encoding='utf-8')

    def write_database(self, database):
        database.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(database)
        try:
            connection.execute('CREATE TABLE synthetic (value TEXT)')
            connection.commit()
        finally:
            connection.close()

    def write_examples(self, state=None, handles=None):
        state = example_state() if state is None else state
        examples = self.restored / 'examples'
        examples.mkdir()
        (examples / 'state.json').write_text(json.dumps(state), encoding='utf-8')
        if handles is None:
            handles = [account['handle'] for account in state['accounts']]
        for handle in handles:
            document = examples / 'did' / handle
            document.mkdir(parents=True)
            (document / 'did.json').write_text(
                json.dumps({'id': f'did:web:{handle}'}), encoding='utf-8')
        return examples

    def test_archive_without_examples_stays_valid(self):
        self.assertEqual(verifier.check_restore(self.restored), (2, 0))

    def test_complete_examples_directory_passes(self):
        self.write_examples()
        self.assertEqual(verifier.check_restore(self.restored), (2, 10))

    def test_missing_did_document_fails(self):
        state = example_state()
        kept = [account['handle'] for account in state['accounts'][:-1]]
        self.write_examples(state=state, handles=kept)
        with self.assertRaisesRegex(ValueError, f'demo-10.{HOST} lacks its published'):
            verifier.check_restore(self.restored)

    def test_missing_private_key_fails(self):
        self.write_examples(state=example_state(initialPrivateKeyHex=''))
        with self.assertRaisesRegex(ValueError, 'lacks its account password or signing key'):
            verifier.check_restore(self.restored)

    def test_missing_account_password_fails(self):
        self.write_examples(state=example_state(password=''))
        with self.assertRaisesRegex(ValueError, 'lacks its account password or signing key'):
            verifier.check_restore(self.restored)

    def test_documents_without_credential_state_fail(self):
        examples = self.write_examples()
        (examples / 'state.json').unlink()
        with self.assertRaisesRegex(ValueError, 'no example credential state'):
            verifier.check_restore(self.restored)

    def test_incomplete_set_of_examples_fails(self):
        self.write_examples(state=example_state(count=9))
        with self.assertRaisesRegex(ValueError, 'not a complete set of ten'):
            verifier.check_restore(self.restored)

    def test_handle_outside_the_ten_names_is_refused(self):
        state = example_state()
        state['accounts'][0]['handle'] = '../../etc'
        self.write_examples(state=state, handles=[])
        with self.assertRaisesRegex(ValueError, 'unexpected handle'):
            verifier.check_restore(self.restored)

    def test_examples_do_not_hide_missing_pds_state(self):
        self.write_examples()
        (self.restored / 'admission' / 'state.sqlite').unlink()
        self.write_database(self.restored / 'pds' / 'another.sqlite')
        with self.assertRaisesRegex(ValueError, 'PDS or admission SQLite state'):
            verifier.check_restore(self.restored)

    def test_a_home_with_only_the_pds_is_complete_and_half_an_account_service_is_not(self):
        config = self.restored / 'open-dating-protocol'
        self.assertTrue(verifier.check_restore(self.restored).account_service)
        shutil.rmtree(self.restored / 'admission')
        with self.assertRaisesRegex(ValueError, r'it has no admission/$'):
            verifier.check_restore(self.restored)
        (config / 'admission.env').unlink()
        (config / 'authority.env').unlink()
        checked = verifier.check_restore(self.restored)
        self.assertEqual((checked, checked.account_service), ((1, 0), False))
        (config / 'admission.env').write_text('ODP_ACCOUNTS_ORIGIN=x\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'it has no open-dating-protocol/authority.env, admission/'):
            verifier.check_restore(self.restored)

    def test_empty_sqlite_file_is_refused(self):
        (self.restored / 'pds' / 'state.sqlite').write_bytes(b'')
        with self.assertRaisesRegex(ValueError, 'no valid header'):
            verifier.check_restore(self.restored)

    def test_standby_needs_its_database_key_and_matching_config_files(self):
        standby = self.restored / 'standby'
        standby.mkdir()
        key = standby / 'attestation-key.json'
        key.write_text('{"wrapped":"v1:synthetic"}', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'not its attestation key and database'):
            verifier.check_restore(self.restored)
        self.write_database(standby / 'standby.sqlite')
        with self.assertRaisesRegex(ValueError, 'lacks the standby configuration'):
            verifier.check_restore(self.restored)
        (self.restored / 'open-dating-protocol' / 'standby.env').write_text('KEY=value\n', encoding='utf-8')
        self.assertEqual(verifier.check_restore(self.restored), (3, 0))
        key.unlink()
        with self.assertRaisesRegex(ValueError, 'not its attestation key and database'):
            verifier.check_restore(self.restored)

    def test_stage_refuses_existing_destination_and_live_tree(self):
        with self.assertRaisesRegex(ValueError, 'must not exist'):
            verifier.staging_destination(self.restored)
        with patch.object(verifier, 'LIVE_PATHS', (self.restored.resolve(),)):
            with self.assertRaisesRegex(ValueError, 'outside the live home'):
                verifier.staging_destination(self.restored / 'new')

    @unittest.skipIf(os.name == 'nt', 'The backup format requires a Linux filesystem')
    def test_verified_restore_can_be_staged_without_changing_live_files(self):
        root = self.restored.parent
        archive = root / 'test.tar.gz'
        with tarfile.open(archive, 'w:gz') as package:
            for path in self.restored.iterdir():
                package.add(path, arcname=path.name)

        def decrypt(_arguments, *, stdin, stdout, **_kwargs):
            # Replace the pathname after hashing. age must still read the open file.
            archive.rename(root / 'verified-input.tar.gz')
            archive.write_bytes(b'not the archive that was hashed')
            stdout.write(stdin.read())

        stage = root / 'staged'
        expected = hashlib.sha256(archive.read_bytes()).hexdigest()
        with patch.object(verifier.subprocess, 'run', side_effect=decrypt):
            with self.assertRaisesRegex(ValueError, 'requires the trusted ciphertext checksum'):
                verifier.verify(archive, root / 'test.key', stage)
            with self.assertRaisesRegex(ValueError, 'trusted ciphertext checksum'):
                verifier.verify(archive, root / 'test.key', stage, '0' * 64)
            self.assertFalse(stage.exists())
            self.assertEqual(verifier.verify(archive, root / 'test.key', stage, expected), (2, 0))
        self.assertEqual(stage.stat().st_mode & 0o777, 0o700)
        self.assertEqual(verifier.check_restore(stage), (2, 0))
        self.assertEqual(verifier.check_restore(self.restored), (2, 0))


if __name__ == '__main__':
    unittest.main()
