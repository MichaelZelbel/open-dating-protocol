#!/usr/bin/env python3
"""Restricted SSH receiver for encrypted, append-only ODP backups."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
from datetime import datetime, timezone


BACKUPS = Path('/srv/odp-offsite-backups')
NAME = re.compile(r'odp-pds-(\d{8}T\d{6}Z)\.tar\.gz\.age')
PEER = re.compile(r'[a-z][a-z0-9-]{1,40}')
SHA = re.compile(r'[0-9a-f]{64}')
MAX_SIZE = 60 * 1024**3
RESERVE = 10 * 1024**3
RETENTION_DAYS = 30
# Each directory always keeps its newest archives, however old, so a home that died or stopped
# sending never loses its last copies to the age rule.
MIN_KEPT_ARCHIVES = 7


def fail(message):
    raise SystemExit(message)


def hash_file(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        while chunk := file.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def prune(backups=BACKUPS):
    # Never delete the newest archives of a directory, however old: if a home dies or stops
    # sending, its last copies are exactly the ones that are needed.
    cutoff = datetime.now(timezone.utc).timestamp() - RETENTION_DAYS * 86400
    archives = sorted(
        ((path.stat().st_mtime, path.name, path) for path in backups.iterdir()
         if NAME.fullmatch(path.name) and path.is_file() and not path.is_symlink()),
        reverse=True,
    )
    for mtime, _, path in archives[MIN_KEPT_ARCHIVES:]:
        if mtime < cutoff:
            path.unlink()


def peer_directory(peer, backups=BACKUPS):
    if not PEER.fullmatch(peer):
        fail('Invalid backup peer.')
    peers = backups / 'peers'
    destination = peers / peer
    if any(path.is_symlink() or not path.is_dir() for path in (backups, peers, destination)):
        fail('Backup peer directory is unavailable.')
    return destination


def prune_all(backups=BACKUPS):
    prune(backups)
    peers = backups / 'peers'
    if peers.is_dir() and not peers.is_symlink():
        for peer in peers.iterdir():
            if PEER.fullmatch(peer.name) and peer.is_dir() and not peer.is_symlink():
                prune(peer)


def receive(command, stream, backups=BACKUPS):
    parts = command.split()
    if len(parts) != 3 or parts[0] != 'receive' or not NAME.fullmatch(parts[1]) or not SHA.fullmatch(parts[2]):
        fail('Invalid backup request.')
    name, expected = parts[1:]
    if not backups.is_dir() or backups.is_symlink():
        fail('Backup directory is unavailable.')
    destination = backups / name
    if destination.exists():
        if hash_file(destination) == expected:
            print(f'Already stored: {name}')
            return
        fail('Backup name already exists with different content.')

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=backups, prefix='.incoming-', delete=False) as output:
            temporary = Path(output.name)
            digest = hashlib.sha256()
            size = 0
            while chunk := stream.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_SIZE or shutil.disk_usage(backups).free < RESERVE + len(chunk):
                    fail('Backup exceeds size or free-space limit.')
                output.write(chunk)
                digest.update(chunk)
            output.flush()
            os.fsync(output.fileno())
        if size == 0 or digest.hexdigest() != expected:
            fail('Backup ciphertext checksum mismatch.')
        # A hard link preserves no-overwrite semantics even under concurrent uploads.
        os.link(temporary, destination, follow_symlinks=False)
        os.chmod(destination, 0o600)
        print(f'Stored encrypted backup: {name} ({size} bytes)')
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

    prune(backups)


if __name__ == '__main__':
    if sys.argv[1:] == ['--prune']:
        prune_all()
    elif len(sys.argv) == 3 and sys.argv[1] == '--peer':
        receive(os.environ.get('SSH_ORIGINAL_COMMAND', ''), sys.stdin.buffer, peer_directory(sys.argv[2]))
    elif len(sys.argv) == 1:
        receive(os.environ.get('SSH_ORIGINAL_COMMAND', ''), sys.stdin.buffer)
    else:
        fail('Invalid receiver command.')
