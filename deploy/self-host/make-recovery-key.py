#!/usr/bin/env python3
"""Create the operator's PLC recovery key with only python3 and openssl.

Writes {"did": "did:key:zQ3...", "privateKeyHex": "..."} (the same shape as
deploy/authority-service/create-recovery-key.mjs) to the file given, which must
not exist yet. The private key goes nowhere else. The installer puts this file
on memory-backed storage, shows it once, and removes it.

  make-recovery-key.py /dev/shm/odp-recovery.json
  make-recovery-key.py --did-from-private-hex <64 hex>   (prints the did:key; tests only: never call
                                                          it from the installer, argv is world-readable)
"""

import base64
import json
import os
import subprocess
import sys

ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
# secp256k1 public key multicodec 0xe7, as an unsigned varint, then the 33-byte compressed point.
MULTICODEC = bytes([0xE7, 0x01])
# DER prefix of an ECPrivateKey for secp256k1 with only the private scalar (RFC 5915).
PKCS8_FREE_PREFIX = bytes.fromhex(
    '302e0201010420')
SECP256K1_OID_TAIL = bytes.fromhex('a00706052b8104000a')
ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141


def base58(data):
    number = int.from_bytes(data, 'big')
    out = ''
    while number:
        number, rest = divmod(number, 58)
        out = ALPHABET[rest] + out
    return '1' * (len(data) - len(data.lstrip(b'\0'))) + out


def compressed_public_from_private(private_hex):
    scalar = bytes.fromhex(private_hex)
    if len(scalar) != 32 or not 0 < int.from_bytes(scalar, 'big') < ORDER:
        raise SystemExit('Not a valid secp256k1 private key')
    der = PKCS8_FREE_PREFIX + scalar + SECP256K1_OID_TAIL
    pem = (b'-----BEGIN EC PRIVATE KEY-----\n'
           + base64.encodebytes(der) + b'-----END EC PRIVATE KEY-----\n')
    result = subprocess.run(['openssl', 'ec', '-conv_form', 'compressed', '-pubout', '-outform', 'DER'],
                            input=pem, capture_output=True, check=True)
    point = result.stdout[-33:]
    if point[0] not in (2, 3) or len(point) != 33:
        raise SystemExit('openssl returned an unexpected public key')
    return point


def did_key(private_hex):
    return 'did:key:z' + base58(MULTICODEC + compressed_public_from_private(private_hex))


def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--did-from-private-hex':
        print(did_key(sys.argv[2]))
        return
    if len(sys.argv) != 2 or not sys.argv[1].startswith('/'):
        raise SystemExit('Usage: make-recovery-key.py /absolute/path/for/the/private/key.json')
    while True:
        private_hex = os.urandom(32).hex()
        if 0 < int(private_hex, 16) < ORDER:
            break
    did = did_key(private_hex)
    descriptor = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w') as handle:
        handle.write(json.dumps({'did': did, 'privateKeyHex': private_hex}) + '\n')
    print(did)


if __name__ == '__main__':
    main()
