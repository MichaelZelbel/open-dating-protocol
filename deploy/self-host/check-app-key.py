#!/usr/bin/env python3
"""Check the public signing key of a dating app and print it as one line of JSON.

  check-app-key.py FILE

FILE holds one JWK: a public P-256 key (kty EC, crv P-256, x and y of 32 bytes, base64url) with a kid and without
the private part `d`. The home lists the app for profile sharing only with such a key. A private key is refused
(it must never reach the home); on any problem the reason is written to standard error and the exit code is 1.
"""
import base64
import json
import sys

P = 2**256 - 2**224 + 2**192 + 2**96 - 1
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B


def coordinate(value, name):
    if not isinstance(value, str) or not value:
        raise ValueError(f'The key has no {name}.')
    try:
        raw = base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
    except ValueError:
        raise ValueError(f'{name} is not base64url.') from None
    if len(raw) != 32 or base64.urlsafe_b64encode(raw).rstrip(b'=').decode() != value:
        raise ValueError(f'{name} must be 32 bytes in base64url (43 characters).')
    return int.from_bytes(raw, 'big')


def check(text):
    try:
        key = json.loads(text)
    except ValueError:
        raise ValueError('The file is not JSON.') from None
    if not isinstance(key, dict):
        raise ValueError('The file must hold one JSON object (a JWK).')
    if 'd' in key:
        raise ValueError('This is a PRIVATE key (it has "d"). Give only the public key; the private key stays with the app.')
    if key.get('kty') != 'EC' or key.get('crv') != 'P-256':
        raise ValueError('The key must be an EC key on the curve P-256 (kty EC, crv P-256).')
    kid = key.get('kid')
    if not isinstance(kid, str) or not kid.strip() or len(kid) > 200:
        raise ValueError('The key needs a "kid" (its key id).')
    x, y = coordinate(key.get('x'), 'x'), coordinate(key.get('y'), 'y')
    if x >= P or y >= P or (y * y - (x * x * x - 3 * x + B)) % P:
        raise ValueError('x and y are not a point on the curve P-256.')
    return {'kty': 'EC', 'crv': 'P-256', 'x': key['x'], 'y': key['y'], 'kid': kid}


def main():
    if len(sys.argv) != 2:
        print('Usage: check-app-key.py FILE', file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], encoding='utf-8') as handle:
            print(json.dumps(check(handle.read()), separators=(',', ':')))
    except (OSError, ValueError) as error:
        print(f'{sys.argv[1]}: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
