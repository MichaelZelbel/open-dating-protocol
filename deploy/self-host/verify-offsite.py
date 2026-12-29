#!/usr/bin/env python3
"""Decrypt an off-host copy in temporary local storage and verify a restore."""

import argparse
import hashlib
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
LIVE_PATHS = tuple(map(Path, (
    '/etc/open-dating-protocol',
    '/opt/open-dating-protocol-pds',
    '/opt/open-dating-protocol-admission',
    '/var/lib/open-dating-protocol',
    '/var/backups/open-dating-protocol',
    '/srv/odp-offsite-backups',
)))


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


APP_SNAPSHOT_FILES = ('snapshot.json', 'SHA256SUMS', 'database.dump', 'vault.dump', 'pgsodium_root.key', 'storage.tar', 'instance.env')


def check_apps(restored: Path) -> int:
    """Confirm each app snapshot (apps/SLUG, written by cherry-seed-app-backup.sh) is complete and readable.

    Archives of a home without an app have no apps directory and stay valid.
    """
    apps = restored / 'apps'
    if not apps.is_dir():
        return 0
    count = 0
    for snapshot in sorted(path for path in apps.iterdir() if path.is_dir()):
        missing = [name for name in APP_SNAPSHOT_FILES if not (snapshot / name).is_file()]
        if missing:
            raise ValueError(f'Backup holds the app {snapshot.name} but its snapshot lacks {", ".join(missing)}')
        for line in (snapshot / 'SHA256SUMS').read_text(encoding='utf-8').splitlines():
            digest, _, name = line.partition('  ')
            name = name[2:] if name.startswith('./') else name
            target = snapshot / name
            if not name or '..' in Path(name).parts or not target.is_file():
                raise ValueError(f'The snapshot of the app {snapshot.name} lists a file it does not hold')
            with target.open('rb') as handle:
                actual = hashlib.file_digest(handle, 'sha256').hexdigest()
            if actual != digest:
                raise ValueError(f'The snapshot of the app {snapshot.name} does not match its checksums ({name})')
        for dump in ('database.dump', 'vault.dump'):
            with (snapshot / dump).open('rb') as stream:
                if stream.read(5) != b'PGDMP':
                    raise ValueError(f'The {dump} of the app {snapshot.name} is not a database dump')
        if not tarfile.is_tarfile(snapshot / 'storage.tar'):
            raise ValueError(f'The file archive of the app {snapshot.name} cannot be read')
        count += 1
    return count


class Checked(tuple):
    """(SQLite databases, fictional examples) of a restore check; `apps` counts the app snapshots."""
    apps = 0
    account_service = True


def check_restore(restored: Path) -> tuple[int, int]:
    """Check an extracted archive, returning the SQLite and example counts."""
    config = restored / 'open-dating-protocol'
    # As in verify-backup.sh: a home made by install.sh alone has a PDS and neither a Space authority nor an account
    # service. The account service needs all of its parts, and the authority.
    account_service = (config / 'admission.env').exists() or (restored / 'admission').exists()
    settings = ('pds.env', 'deploy.env', *(('authority.env', 'admission.env') if account_service else ()))
    folders = ('pds', *(('admission',) if account_service else ()))
    missing = [f'open-dating-protocol/{name}' for name in settings if not (config / name).is_file()]
    missing += [f'{name}/' for name in folders if not (restored / name).is_dir()]
    if missing:
        raise ValueError(f'Backup is not complete: it has no {", ".join(missing)}')
    databases = [path for path in restored.rglob('*.sqlite') if path.is_file()]
    if not all(any(restored / name in database.parents for database in databases) for name in folders):
        raise ValueError(f'Backup lacks {" or ".join("PDS" if name == "pds" else name for name in folders)} SQLite state')
    standby = restored / 'standby'
    if standby.exists():
        key_file = standby / 'attestation-key.json'
        if not key_file.is_file() or standby / 'standby.sqlite' not in databases:
            raise ValueError('Backup holds standby data but not its attestation key and database')
        key = json.loads(key_file.read_text(encoding='utf-8'))
        if not isinstance(key, dict) or not (key.get('wrapped') or key.get('privateJwk')):
            raise ValueError('Backup holds an incomplete standby attestation key')
        if key.get('wrapped') and not (config / 'standby.env').is_file():
            raise ValueError('Backup lacks the standby configuration needed to open the attestation key')
    for database in databases:
        with database.open('rb') as stream:
            if stream.read(16) != b'SQLite format 3\x00':
                raise ValueError('A restored SQLite database has no valid header')
        connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
        try:
            if connection.execute('PRAGMA quick_check').fetchone() != ('ok',):
                raise ValueError('A restored SQLite database failed quick_check')
        finally:
            connection.close()
    result = Checked((len(databases), check_examples(restored)))
    result.apps = check_apps(restored)
    result.account_service = account_service
    return result


def staging_destination(destination: Path) -> Path:
    parent = destination.parent.resolve(strict=True)
    stage = parent / destination.name
    if any(stage == path or path in stage.parents for path in LIVE_PATHS):
        raise ValueError('Choose a staging directory outside the live home and backup paths')
    if stage.exists() or stage.is_symlink():
        raise ValueError('The staging directory must not exist')
    return stage


def verify(archive: Path, identity: Path, stage_dir: Path | None = None, expected_sha256: str | None = None) -> tuple[int, int]:
    if os.name == 'nt':
        raise SystemExit('Run the restore check in Linux or WSL on drive C; AT DID paths contain colons that Windows cannot extract.')
    if stage_dir is not None and expected_sha256 is None:
        raise ValueError('Staging a backup requires the trusted ciphertext checksum')
    stage_dir = staging_destination(stage_dir) if stage_dir is not None else None
    if expected_sha256 is not None and not re.fullmatch(r'[0-9a-fA-F]{64}', expected_sha256):
        raise ValueError('Expected a SHA-256 digest of the encrypted archive')
    with tempfile.TemporaryDirectory(dir=stage_dir.parent if stage_dir else None, prefix='odp-offsite-restore-') as work:
        work = Path(work)
        clear = work / 'backup.tar.gz'
        with archive.open('rb') as ciphertext, clear.open('wb') as output:
            if expected_sha256 is not None:
                if hashlib.file_digest(ciphertext, 'sha256').hexdigest() != expected_sha256.lower():
                    raise ValueError('Archive does not match the trusted ciphertext checksum')
                ciphertext.seek(0)
            subprocess.run(['age', '--decrypt', '--identity', str(identity)], stdin=ciphertext,
                           stdout=output, check=True, stderr=subprocess.DEVNULL)
        restored = work / 'restored'
        restored.mkdir(mode=0o700)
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
        result = check_restore(restored)
        if stage_dir is not None:
            # Reserve the new path after verifying the archive. Never replace a preexisting target.
            stage_dir.mkdir(mode=0o700)
            try:
                restored.replace(stage_dir)
            except OSError:
                stage_dir.rmdir()
                raise
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ciphertext', type=Path)
    parser.add_argument('--identity', type=Path, required=True)
    parser.add_argument('--stage-dir', type=Path, help='Keep verified plaintext in a new private staging directory')
    parser.add_argument('--sha256', help='Expected ciphertext checksum from a trusted sender receipt')
    args = parser.parse_args()
    if args.stage_dir and not args.sha256:
        parser.error('--stage-dir requires --sha256 from a trusted sender receipt')
    checked = verify(args.ciphertext, args.identity, args.stage_dir, args.sha256)
    count, examples = checked
    message = (f'Encrypted off-host backup decrypted and restored in isolation; '
               f'{count} databases passed SQLite quick_check.')
    if examples:
        message += f' {examples} fictional example identities kept their credentials and did:web documents.'
    if getattr(checked, 'apps', 0):
        message += f' {checked.apps} app snapshot(s) (database, files, secrets) are complete and readable.'
    if not getattr(checked, 'account_service', True):
        message += ' It holds no account service (admission.env, admission/). That is right only for a home without one.'
    print(message)
    if args.stage_dir:
        print(f'Verified plaintext staged at {args.stage_dir}. No services or live files were changed.')
