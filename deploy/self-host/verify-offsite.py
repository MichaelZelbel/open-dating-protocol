#!/usr/bin/env python3
"""Decrypt an off-host copy in temporary local storage and verify a restore."""

import argparse
import os
from pathlib import Path, PurePosixPath
import sqlite3
import subprocess
import tarfile
import tempfile


def verify(archive: Path, identity: Path) -> int:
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
        return len(databases)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ciphertext', type=Path)
    parser.add_argument('--identity', type=Path, required=True)
    args = parser.parse_args()
    count = verify(args.ciphertext, args.identity)
    print(f'Encrypted off-host backup decrypted and restored in isolation; {count} databases passed SQLite quick_check.')
