#!/usr/bin/env python3
"""Create or verify one permanent ODP dating Space authority on the local PDS.

The password and recovery key must be prepared in a root-only environment file.
This command never prints credentials and refuses a non-loopback admin endpoint.
"""

import argparse
import base64
import json
import os
import stat
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


SPACE_TYPE = "com.opendatingprotocol.datingSpace"


class SetupError(Exception):
    pass


def read_env(path):
    file = Path(path)
    if not file.is_file() or stat.S_IMODE(file.stat().st_mode) & 0o077:
        raise SetupError(f"Secrets file must exist and be root-only: {file}")
    values = {}
    for line in file.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or not key:
            raise SetupError(f"Malformed secrets file: {file}")
        values[key] = value
    return values


def call(base, method, nsid, body=None, bearer=None, admin=None, params=None):
    uri = base + "/xrpc/" + nsid
    if params:
        uri += "?" + urllib.parse.urlencode(params)
    headers = {"content-type": "application/json"}
    if bearer:
        headers["authorization"] = "Bearer " + bearer
    if admin:
        headers["authorization"] = "Basic " + base64.b64encode(("admin:" + admin).encode()).decode()
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(uri, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read())
        except ValueError:
            detail = {}
        raise SetupError(f"{nsid}: HTTP {exc.code} {detail.get('error', 'error')}: {detail.get('message', '')}") from None


def has_spaces(base):
    # The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
    try:
        call(base, "GET", "com.atproto.space.getRepo")
    except SetupError as exc:
        return "HTTP 400" in str(exc) and "Invalid com.atproto.space.getRepo params" in str(exc)
    return False


def write_json_atomic(path, obj):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".space-", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            os.fchmod(output.fileno(), 0o600)
            json.dump(obj, output, indent=2)
            output.write("\n")
        os.replace(name, target)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def setup(base, pds_env, authority_env, config_path):
    if not (base.startswith("http://127.0.0.1:") or base.startswith("http://localhost:")):
        raise SetupError("Refusing to send administrator credentials beyond a PDS loopback port")
    pds = read_env(pds_env)
    authority = read_env(authority_env)
    hostname = pds.get("PDS_HOSTNAME", "")
    account_handle = authority.get("ODP_SPACE_AUTHORITY_HANDLE") or f"authority.{hostname}"
    account_email = authority.get("ODP_SPACE_AUTHORITY_EMAIL") or pds.get("PDS_CONTACT_EMAIL_ADDRESS", "")
    if not hostname or not account_email:
        raise SetupError("PDS hostname and authority contact email are required")
    password = authority.get("ODP_SPACE_AUTHORITY_PASSWORD", "")
    recovery_did = authority.get("ODP_SPACE_AUTHORITY_RECOVERY_DID", "")
    if len(password) < 32 or not recovery_did.startswith("did:key:") or not pds.get("PDS_ADMIN_PASSWORD"):
        raise SetupError("Authority password, recovery DID, or PDS admin key is absent")
    server = call(base, "GET", "com.atproto.server.describeServer")
    if server.get("did") != f"did:web:{hostname}" or not has_spaces(base):
        raise SetupError("The loopback endpoint is not the configured Spaces PDS")
    try:
        account = call(base, "POST", "com.atproto.server.createSession", {
            "identifier": account_handle,
            "password": password,
        })
    except SetupError as exc:
        if "AuthenticationRequired" not in str(exc) and "InvalidRequest" not in str(exc):
            raise
        invite = call(base, "POST", "com.atproto.server.createInviteCode", {"useCount": 1},
                      admin=pds["PDS_ADMIN_PASSWORD"])["code"]
        account = call(base, "POST", "com.atproto.server.createAccount", {
            "handle": account_handle,
            "email": account_email,
            "password": password,
            "recoveryKey": recovery_did,
            "inviteCode": invite,
        })
    did = account["did"]
    if account.get("handle") != account_handle or not did.startswith("did:plc:"):
        raise SetupError("Authority identity differs from the expected handle")
    space = f"at:space/{did}/{SPACE_TYPE}/main"
    try:
        existing = call(base, "GET", "com.atproto.space.getSpace", bearer=account["accessJwt"],
                        params={"space": space})
        if existing.get("policy", {}).get("$type") != "com.atproto.memberspace.policy":
            raise SetupError("Existing dating Space has an unexpected policy")
    except SetupError as exc:
        if "SpaceNotFound" not in str(exc) and "RecordNotFound" not in str(exc):
            raise
        result = call(base, "POST", "com.atproto.space.createSpace", {
            "spaceType": SPACE_TYPE,
            "skey": "main",
            "policy": {"$type": "com.atproto.memberspace.policy"},
        }, bearer=account["accessJwt"])
        if result.get("space") != space:
            raise SetupError("PDS returned an unexpected Space URI")
    write_json_atomic(config_path, {
        "pdsUrl": f"https://{hostname}",
        "spaceUri": space,
        "authorityDid": did,
        "authorityHandle": account_handle,
        "spaceType": SPACE_TYPE,
        "policy": "com.atproto.memberspace.policy",
    })
    return did, space


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pds-url", default="http://127.0.0.1:31338")
    parser.add_argument("--pds-env", default="/etc/open-dating-protocol/pds.env")
    parser.add_argument("--authority-env", default="/etc/open-dating-protocol/authority.env")
    parser.add_argument("--config-out", default="/etc/open-dating-protocol/space.json")
    args = parser.parse_args()
    did, space = setup(args.pds_url, args.pds_env, args.authority_env, args.config_out)
    print(f"Verified ODP authority {did} and private dating Space {space}")


if __name__ == "__main__":
    try:
        main()
    except (SetupError, OSError, KeyError, ValueError) as exc:
        print(f"initialize-authority: {exc}", file=sys.stderr)
        sys.exit(1)
