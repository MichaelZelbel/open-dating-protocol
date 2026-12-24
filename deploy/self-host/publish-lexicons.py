#!/usr/bin/env python3
"""Publish ODP Lexicons as public records in the authority's normal AT repo."""

import json
import importlib.util
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("initialize_authority", Path(__file__).with_name("initialize-authority.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
call, read_env, SetupError = module.call, module.read_env, module.SetupError


def publish(base, pds_env, authority_env, lexicon_dir, space_config):
    read_env(pds_env)
    authority = read_env(authority_env)
    space = json.loads(Path(space_config).read_text())
    session = call(base, "POST", "com.atproto.server.createSession", {
        "identifier": space["authorityHandle"],
        "password": authority["ODP_SPACE_AUTHORITY_PASSWORD"],
    })
    did = session["did"]
    token = session["accessJwt"]
    expected = space["authorityDid"]
    if did != expected:
        raise SetupError("Authority DID does not match live Space")
    for name in ("defs", "profile", "listing", "datingSpace", "intimateProfile", "intimateSpace", "chatSpace", "chat", "chatMessage"):
        lexicon = json.loads((Path(lexicon_dir) / f"{name}.json").read_text())
        nsid = f"com.opendatingprotocol.{name}"
        if lexicon.get("id") != nsid:
            raise SetupError(f"Wrong NSID in {name}")
        record = {"$type": "com.atproto.lexicon.schema", **lexicon}
        call(base, "POST", "com.atproto.repo.putRecord", {
            "repo": did,
            "collection": "com.atproto.lexicon.schema",
            "rkey": nsid,
            "record": record,
            "validate": True,
        }, bearer=token)
        result = call(base, "GET", "com.atproto.repo.getRecord", params={
            "repo": did, "collection": "com.atproto.lexicon.schema", "rkey": nsid,
        })
        if result["value"] != record:
            raise SetupError(f"Published {nsid} differs from source")
        print(f"Published and read back {nsid}")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit("Usage: publish-lexicons.py <lexicon-dir> [PDS loopback URL]")
    publish(sys.argv[2] if len(sys.argv) == 3 else "http://127.0.0.1:31338",
            "/etc/open-dating-protocol/pds.env", "/etc/open-dating-protocol/authority.env",
            sys.argv[1], "/etc/open-dating-protocol/space.json")
