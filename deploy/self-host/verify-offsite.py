#!/usr/bin/env python3
"""Decrypt an off-host copy in temporary local storage and verify a restore."""

import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import subprocess
import tarfile
import tempfile


EXAMPLE_COUNT = 10
EXAMPLE_HANDLE = re.compile(r'demo-(0[1-9]|10)\.[a-z0-9.-]+')


def check_examples(restored: Path) -> int:
    """Confirm a restored home can serve and sign for the fictional examples again.

    Archives written before the examples existed have no examples directory and
    stay valid; once the directory is there it has to be complete.
    """
    examples = restored / 'examples'
    if not examples.is_dir():
        return 0
    state_file = examples / 'state.json'
    if not state_file.is_file():
        raise ValueError('Backup holds example documents but no example credential state')
    state = json.loads(state_file.read_text(encoding='utf-8'))
    accounts = state.get('accounts') or []
    if state.get('version') != 1 or len(accounts) != EXAMPLE_COUNT:
        raise ValueError('Example credential state is not a complete set of ten')
    for account in accounts:
        handle = account.get('handle') or ''
        if not EXAMPLE_HANDLE.fullmatch(handle):
            raise ValueError('Example credential state names an unexpected handle')
        if not account.get('password') or not account.get('initialPrivateKeyHex'):
            raise ValueError(f'Example {handle} lacks its account password or signing key')
        if not (examples / 'did' / handle / 'did.json').is_file():
            raise ValueError(f'Example {handle} lacks its published did:web document')
    return len(accounts)


def check_restore(restored: Path) -> tuple[int, int]:
    """Check an extracted archive, returning the SQLite and example counts."""
    required = [restored / 'pds', restored / 'open-dating-protocol' / 'pds.env',
                restored / 'open-dating-protocol' / 'deploy.env',
                restored / 'open-dating-protocol' / 'authority.env',
                restored / 'open-dating-protocol' / 'admission.env',
                restored / 'admission']
    if not all(path.exists() for path in required):
        raise ValueError('Backup lacks PDS, authority, admission, or configuration data')
    databases = list(restored.rglob('*.sqlite'))
    if len(databases) < 2:
        raise ValueError('Backup lacks PDS or admission SQLite state')
    for database in databases:
        connection = sqlite3.connect(f'file:{database}?mode=ro', uri=True)
        try:
            if connection.execute('PRAGMA quick_check').fetchone() != ('ok',):
                raise ValueError('A restored SQLite database failed quick_check')
        finally:
            connection.close()
    return len(databases), check_examples(restored)


def verify(archive: Path, identity: Path) -> tuple[int, int]:
    if os.name == 'nt':
        raise SystemExit('Run the restore check in Linux or WSL on drive C; AT DID paths contain colons that Windows cannot extract.')
    with tempfile.TemporaryDirectory(prefix='odp-offsite-restore-') as work:
        work = Path(work)
        clear = work / 'backup.tar.gz'
        with clear.open('wb') as output:
            subprocess.run(['age', '--decrypt', '--identity', str(identity), str(archive)],
                           stdout=output, check=True, stderr=subprocess.DEVNULL)
        restored = work / 'restored'
        restored.mkdir()
        with tarfile.open(clear, 'r:gz') as package:
            members = package.getmembers()
            if not members or any(
                member.name.startswith('/')
                or not PurePosixPath(member.name).parts
                or '..' in PurePosixPath(member.name).parts
                or '\\' in member.name
                or ':' in PurePosixPath(member.name).parts[0]
                or not (member.isfile() or member.isdir())
                for member in members
            ):
                raise ValueError('Backup contains unsafe or unsupported paths')
            package.extractall(restored, filter='data')
        return check_restore(restored)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ciphertext', type=Path)
    parser.add_argument('--identity', type=Path, required=True)
    args = parser.parse_args()
    count, examples = verify(args.ciphertext, args.identity)
    message = (f'Encrypted off-host backup decrypted and restored in isolation; '
               f'{count} databases passed SQLite quick_check.')
    if examples:
        message += f' {examples} fictional example identities kept their credentials and did:web documents.'
    print(message)
