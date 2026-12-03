#!/usr/bin/env python3
"""Seed ten fictional accounts into the disposable localhost Spaces lab.

This command accepts no URL. It refuses any container except our labeled, local-only,
development-mode lab and refuses accounts it cannot authenticate as demo accounts.
"""

import argparse
import base64
import hashlib
import hmac
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures" / "demo-profiles.json"
DEMO_VIDEO = ROOT / "fixtures" / "demo-clip.mp4"
VIDEO_MAX_BYTES = 16 * 1024 * 1024
LOCAL_CONFIG = ROOT / "lab" / "space-config.json"
NAME = "odp-spaces-alpha-safe-pds"
BRIDGE = "odp-spaces-alpha-safe-bridge"
PLC = "odp-spaces-alpha-safe-plc"
PG = "odp-spaces-alpha-safe-pg"
NETWORK = "odp-spaces-alpha-safe-net"
VOLUME = "odp-spaces-alpha-safe-data"
IMAGE = "ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93"
SPACE_TYPE = "com.opendatingprotocol.datingSpace"
PROFILE = "com.opendatingprotocol.profile"
LISTING = "com.opendatingprotocol.listing"
TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz"


class SeedError(Exception):
    pass


class ApiError(SeedError):
    def __init__(self, status, body):
        self.status = status
        try:
            detail = json.loads(body)
        except ValueError:
            detail = {}
        self.code = detail.get("error")
        self.message = detail.get("message", body)
        super().__init__(f"HTTP {status}: {self.code or 'error'}: {self.message}")


def inspect_lab(require_running=True):
    try:
        result = subprocess.run(["docker", "inspect", NAME, BRIDGE, PLC, PG], capture_output=True, text=True, check=True)
        network_result = subprocess.run(["docker", "network", "inspect", NETWORK], capture_output=True, text=True, check=True)
    except (OSError, subprocess.CalledProcessError) as exc:
        raise SeedError("Start the disposable lab with bash install/spaces-lab.sh start") from exc
    containers = {item["Name"].lstrip("/"): item for item in json.loads(result.stdout)}
    container = containers[NAME]
    bridge = containers[BRIDGE]
    plc = containers[PLC]
    pg = containers[PG]
    network = json.loads(network_result.stdout)[0]
    labels = container["Config"].get("Labels") or {}
    env = dict(item.split("=", 1) for item in container["Config"]["Env"] if "=" in item)
    ports = (bridge["HostConfig"].get("PortBindings") or {}).get("3001/tcp") or []
    mounts = container.get("Mounts", [])
    if labels.get("org.opendatingprotocol.alpha-safe-lab") != "true" or container["Config"]["Image"] != IMAGE:
        raise SeedError("Refusing a container that is not our pinned disposable lab")
    if any(item["Config"].get("Labels", {}).get("org.opendatingprotocol.alpha-safe-lab") != "true" for item in (bridge, plc, pg)):
        raise SeedError("Refusing a bridge, PLC or database not owned by this lab")
    if not network.get("Internal") or network.get("Labels", {}).get("org.opendatingprotocol.alpha-safe-lab") != "true":
        raise SeedError("Refusing a lab network with outbound access")
    if require_running and not container["State"]["Running"]:
        raise SeedError("Start the disposable lab before seeding")
    if env.get("PDS_HOSTNAME") != "localhost" or env.get("PDS_DEV_MODE") != "true":
        raise SeedError("Refusing a non-development PDS")
    if env.get("PDS_INVITE_REQUIRED") != "true" or env.get("PDS_CRAWLERS") != "":
        raise SeedError("Refusing a PDS with changed invite or crawler settings")
    if env.get("PDS_DID_PLC_URL") != f"http://{PLC}:3000":
        raise SeedError("Refusing a PDS that does not use the local PLC directory")
    if env.get("PDS_BLOB_UPLOAD_LIMIT") != str(VIDEO_MAX_BYTES):
        raise SeedError("Refusing a lab without the 16 MiB video upload limit")
    if any(item["HostConfig"]["NetworkMode"] != NETWORK for item in (container, plc, pg)):
        raise SeedError("Refusing a lab service outside the internal network")
    if any(set(item["NetworkSettings"]["Networks"]) != {NETWORK} for item in (container, plc, pg)):
        raise SeedError("Refusing a lab service attached to an outbound network")
    if any(binding for item in (container, plc, pg) for binding in (item["HostConfig"].get("PortBindings") or {}).values()):
        raise SeedError("Refusing a directly published lab service port")
    if require_running and any(not item["State"]["Running"] for item in (bridge, plc, pg)):
        raise SeedError("Refusing a lab with a stopped bridge, PLC or database")
    if set(bridge["NetworkSettings"]["Networks"]) != {NETWORK, "bridge"}:
        raise SeedError("Refusing a bridge outside the two expected networks")
    if bridge["Config"]["Entrypoint"] != ["node"] or bridge["Config"]["Cmd"] != ["/proxy.js"]:
        raise SeedError("Refusing an unexpected local bridge command")
    proxy_mounts = [mount for mount in bridge.get("Mounts", []) if mount.get("Destination") == "/proxy.js"]
    if len(proxy_mounts) != 1 or proxy_mounts[0].get("RW") is not False:
        raise SeedError("Refusing a bridge without its read-only local proxy")
    data_mounts = [mount for mount in mounts if mount.get("Destination") == "/pds"]
    if len(data_mounts) != 1 or data_mounts[0].get("Name") != VOLUME:
        raise SeedError("Refusing a PDS without the disposable lab volume")
    if any(mount.get("Destination") not in ("/pds", "/app/data") for mount in mounts):
        raise SeedError("Refusing a PDS with unexpected mounts")
    if len(ports) != 1 or ports[0].get("HostIp") != "127.0.0.1":
        raise SeedError("Refusing a PDS that is not bound to localhost only")
    port = int(ports[0]["HostPort"])
    if not 1024 <= port <= 65535:
        raise SeedError("Invalid local lab port")
    return f"http://127.0.0.1:{port}", env["PDS_ADMIN_PASSWORD"]


class PDS:
    def __init__(self, base):
        self.base = base

    def call(self, method, nsid, payload=None, token=None, admin=None, params=None, content_type="application/json"):
        path = nsid + ("?" + urllib.parse.urlencode(params) if params else "")
        if isinstance(payload, bytes):
            data = payload
        elif payload is not None:
            data = json.dumps(payload, separators=(",", ":")).encode()
        else:
            data = None
        headers = {"content-type": content_type}
        if token:
            headers["authorization"] = "Bearer " + token
        if admin:
            headers["authorization"] = "Basic " + base64.b64encode(("admin:" + admin).encode()).decode()
        req = urllib.request.Request(self.base + "/xrpc/" + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=15) as response:
                body = response.read()
                return json.loads(body) if body else {}
        except urllib.error.HTTPError as exc:
            raise ApiError(exc.code, exc.read().decode(errors="replace")) from None

    def get_blob(self, space, repo, cid, token):
        params = urllib.parse.urlencode({"space": space, "repo": repo, "cid": cid})
        request = urllib.request.Request(
            self.base + "/xrpc/com.atproto.space.getBlob?" + params,
            headers={"Authorization": "Bearer " + token},
        )
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                return response.read(), response.headers.get_content_type()
        except urllib.error.HTTPError as exc:
            raise ApiError(exc.code, exc.read().decode(errors="replace")) from None

    def has_spaces(self):
        # The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
        try:
            self.call("GET", "com.atproto.space.getRepo")
        except ApiError as exc:
            return exc.status == 400 and "Invalid com.atproto.space.getRepo params" in str(exc.message)
        return False

    def ready(self):
        for attempt in range(30):
            try:
                self.call("GET", "_health")
                server = self.call("GET", "com.atproto.server.describeServer")
                if server.get("did") != "did:web:localhost" or not self.has_spaces():
                    raise SeedError("Refusing a PDS that is not the local Spaces lab")
                if server.get("availableUserDomains") != [".test"]:
                    raise SeedError("Refusing a PDS that does not use test-only handles")
                if server.get("blobUploadLimit", 0) < VIDEO_MAX_BYTES:
                    raise SeedError("The lab must allow 16 MiB video blobs; recreate this disposable lab with the current installer")
                return
            except (OSError, ApiError):
                if attempt == 29:
                    raise SeedError("Local lab PDS did not become ready") from None
                time.sleep(1)

    def repo_dids(self):
        dids = set()
        cursor = None
        while True:
            params = {"limit": 100}
            if cursor:
                params["cursor"] = cursor
            page = self.call("GET", "com.atproto.sync.listRepos", params=params)
            dids.update(repo["did"] for repo in page["repos"])
            cursor = page.get("cursor")
            if not cursor:
                return dids
            if len(dids) > 1000:
                raise SeedError("Refusing a lab with too many accounts")

    def actor_accounts(self):
        # The pinned image has no admin account-list endpoint. Read its
        # local actor table so even a deactivated account blocks the seed.
        source = (
            "const pds=require('fs').realpathSync('/app/node_modules/@atproto/pds');"
            "const D=require(require.resolve('better-sqlite3',{paths:[pds]}));"
            "const db=new D('/pds/account.sqlite',{readonly:true});"
            "process.stdout.write(JSON.stringify(db.prepare('select did,handle from actor').all()));"
        )
        try:
            result = subprocess.run(["docker", "exec", NAME, "node", "-e", source],
                                    capture_output=True, text=True, check=True)
            return json.loads(result.stdout)
        except (OSError, subprocess.CalledProcessError, ValueError) as exc:
            raise SeedError("Cannot verify all local accounts in the pinned lab database") from exc


def demo_password(admin, account_id):
    return hmac.new(admin.encode(), f"odp-demo-{account_id}".encode(), hashlib.sha256).hexdigest()


def get_session(pds, admin, account_id):
    return pds.call("POST", "com.atproto.server.createSession", {
        "identifier": f"odp-demo-{account_id}.test", "password": demo_password(admin, account_id),
    })


def preflight_accounts(pds, admin, fixtures):
    existing = {}
    for item in fixtures:
        try:
            existing[item["id"]] = get_session(pds, admin, item["id"])
        except ApiError as exc:
            if exc.status not in (400, 401) or exc.code not in ("AuthenticationRequired", "InvalidRequest"):
                raise
    expected = {account["did"]: f"odp-demo-{account_id}.test" for account_id, account in existing.items()}
    actors = pds.actor_accounts()
    if any(actor["did"] not in expected or actor["handle"] != expected[actor["did"]] for actor in actors):
        raise SeedError("Refusing to seed: the lab has accounts outside this fictional fixture set")
    if pds.repo_dids() - set(expected):
        raise SeedError("Refusing to seed: the lab has unknown repositories")
    return existing


def create_missing_accounts(pds, admin, fixtures, existing):
    for item in fixtures:
        account_id = item["id"]
        if account_id in existing:
            continue
        invite = pds.call("POST", "com.atproto.server.createInviteCode", {"useCount": 1}, admin=admin)["code"]
        existing[account_id] = pds.call("POST", "com.atproto.server.createAccount", {
            "handle": f"odp-demo-{account_id}.test",
            "email": f"odp-demo-{account_id}@example.invalid",
            "password": demo_password(admin, account_id),
            "inviteCode": invite,
        })
    if {actor["did"] for actor in pds.actor_accounts()} != {account["did"] for account in existing.values()}:
        raise SeedError("The lab account list changed unexpectedly during seeding")
    return existing


def space_uri(authority):
    return f"at:space/{authority}/{SPACE_TYPE}/demo"


def ensure_space(pds, token, authority):
    uri = space_uri(authority)
    try:
        result = pds.call("GET", "com.atproto.space.getSpace", token=token, params={"space": uri})
        if result.get("policy", {}).get("$type") != "com.atproto.memberspace.policy":
            raise SeedError("The demo Space has an unexpected policy")
    except ApiError as exc:
        if exc.code not in ("SpaceNotFound", "RecordNotFound") and exc.status != 404:
            raise
        result = pds.call("POST", "com.atproto.space.createSpace", {
            "spaceType": SPACE_TYPE, "skey": "demo",
            "policy": {"$type": "com.atproto.memberspace.policy"},
        }, token=token)
        if result.get("space") != uri:
            raise SeedError("PDS created an unexpected Space")
    return uri


def ensure_members(pds, token, space, fixtures, accounts):
    expected = {accounts[item["id"]]["did"] for item in fixtures if item["id"] != "01"}
    members = {}
    cursor = None
    while True:
        params = {"space": space, "limit": 100}
        if cursor:
            params["cursor"] = cursor
        page = pds.call("GET", "com.atproto.memberspace.listMembers", token=token, params=params)
        members.update({member["did"]: member for member in page["members"]})
        cursor = page.get("cursor")
        if not cursor:
            break
    if set(members) - expected - {accounts["01"]["did"]}:
        raise SeedError("Refusing a demo Space with non-demo members")
    if any(not member["read"] or not member["write"] for did, member in members.items() if did in expected):
        raise SeedError("Refusing to overwrite a changed demo membership")
    missing = expected - set(members)
    if missing:
        pds.call("POST", "com.atproto.memberspace.putMembers", {
            "space": space,
            "members": [
                {"$type": "com.atproto.memberspace.defs#member", "did": did, "read": True, "write": True}
                for did in sorted(missing)
            ],
        }, token=token)


def png_chunk(kind, content):
    return struct.pack("!I", len(content)) + kind + content + struct.pack("!I", zlib.crc32(kind + content) & 0xFFFFFFFF)


def synthetic_png(account_id, index):
    """A deterministic abstract image, visibly test data and never a human face."""
    digest = hashlib.sha256(f"odp-demo-{account_id}-{index}".encode()).digest()
    colors = [tuple(80 + byte % 150 for byte in digest[offset:offset + 3]) for offset in (0, 3, 6)]
    rows = []
    for y in range(64):
        row = bytearray(b"\x00")
        for x in range(64):
            color = colors[((x // 12) + (y // 12)) % len(colors)]
            row.extend(color)
        rows.append(bytes(row))
    return (b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", struct.pack("!2I5B", 64, 64, 8, 2, 0, 0, 0))
            + png_chunk(b"IDAT", zlib.compress(b"".join(rows))) + png_chunk(b"IEND", b""))


def upload_image(pds, token, account_id, index):
    result = pds.call("POST", "com.atproto.repo.uploadBlob", synthetic_png(account_id, index),
                      token=token, content_type="image/png")
    return result["blob"]


def upload_demo_video(pds, token):
    data = DEMO_VIDEO.read_bytes()
    if not (1 <= len(data) <= VIDEO_MAX_BYTES) or data[4:8] != b"ftyp":
        raise SeedError("The fictional video fixture is missing or invalid")
    blob = pds.call("POST", "com.atproto.repo.uploadBlob", data,
                    token=token, content_type="video/mp4")["blob"]
    if blob.get("mimeType") != "video/mp4" or blob.get("size") != len(data):
        raise SeedError("PDS returned unexpected video blob metadata")
    return blob


def listing_tid(account_id):
    number = (1700000000000000 << 10) | int(account_id)
    chars = []
    for _ in range(13):
        chars.append(TID_ALPHABET[number & 31])
        number >>= 5
    return "".join(reversed(chars))


def tid_from_number(number):
    chars = []
    for _ in range(13):
        chars.append(TID_ALPHABET[number & 31])
        number >>= 5
    return "".join(reversed(chars))


def record_uri(space, did, collection, rkey):
    return f"{space}/{did}/{collection}/{rkey}"


def put_if_absent(pds, space, did, token, collection, rkey, record):
    params = {"space": space, "repo": did, "collection": collection, "rkey": rkey}
    try:
        old = pds.call("GET", "com.atproto.space.getRecord", token=token, params=params)["value"]
    except ApiError as exc:
        if exc.code not in ("RecordNotFound", "RepoNotFound") and exc.status != 404:
            raise
        old = None
    if old is not None:
        if old != record:
            raise SeedError(f"Refusing to overwrite an edited demo record: {collection}/{rkey}")
        return False
    pds.call("POST", "com.atproto.space.putRecord", {
        **params, "record": record, "validate": False,
    }, token=token)
    stored = pds.call("GET", "com.atproto.space.getRecord", token=token, params=params)["value"]
    if stored != record:
        raise SeedError(f"PDS did not return the expected {collection} record")
    return True


def seed(pds, fixtures, accounts):
    authority = accounts["01"]["did"]
    owner_token = accounts["01"]["accessJwt"]
    space = ensure_space(pds, owner_token, authority)
    ensure_members(pds, owner_token, space, fixtures, accounts)
    changed = 0
    for item in fixtures:
        account_id = item["id"]
        account = accounts[account_id]
        did, token = account["did"], account["accessJwt"]
        profile = dict(item["profile"])
        images = []
        for index, kind in enumerate(item["imageKinds"], 1):
            blob = upload_image(pds, token, account_id, index)
            images.append({"image": blob, "kind": kind, "alt": f"Abstract fictional test image {index}"})
        if images:
            profile["images"] = images
            profile["picture"] = images[0]["image"]
            profile["pictureKind"] = images[0]["kind"]
        if item.get("demoVideo"):
            if not images:
                raise SeedError("A demo video needs a poster image")
            profile["videos"] = [{
                "video": upload_demo_video(pds, token),
                "poster": images[0]["image"],
                "durationMs": 3000,
                "alt": "A moving geometric test pattern with no people or speech.",
            }]
        changed += put_if_absent(pds, space, did, token, PROFILE, "self", profile)
        listing = {"$type": LISTING, "profile": record_uri(space, did, PROFILE, "self"), **item["listing"]}
        changed += put_if_absent(pds, space, did, token, LISTING, listing_tid(account_id), listing)
    return space, changed


def write_local_config(base, space, authority, accounts):
    """Give local clients a non-secret connection contract without publishing it."""
    if not base.startswith("http://127.0.0.1:"):
        raise SeedError("Refusing to export a non-local lab endpoint")
    config = {
        "pdsUrl": base,
        "spaceUri": space,
        "authorityDid": authority,
        "memberHandles": [accounts["01"]["handle"], accounts["02"]["handle"]],
    }
    LOCAL_CONFIG.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=LOCAL_CONFIG.parent, prefix=".space-config-", delete=False
    ) as output:
        temp_path = Path(output.name)
        os.chmod(temp_path, 0o600)
        json.dump(config, output, indent=2)
        output.write("\n")
    os.replace(temp_path, LOCAL_CONFIG)
    return LOCAL_CONFIG


def verify_demo_video(pds, space, accounts):
    account = accounts["03"]
    params = {"space": space, "repo": account["did"], "collection": PROFILE, "rkey": "self"}
    record = pds.call("GET", "com.atproto.space.getRecord", token=account["accessJwt"], params=params)["value"]
    items = record.get("videos") or []
    if len(items) != 1:
        raise SeedError("The fictional Space profile has no single test video")
    video = items[0]["video"]
    expected = DEMO_VIDEO.read_bytes()
    if video.get("mimeType") != "video/mp4" or video.get("size") != len(expected):
        raise SeedError("The stored test video metadata differs from the fixture")
    actual, content_type = pds.get_blob(space, account["did"], video["ref"]["$link"], account["accessJwt"])
    if actual != expected or content_type != "video/mp4":
        raise SeedError("The authorized Space video download differs from the uploaded MP4")


def record_in_list(pds, space, did, token, collection, rkey):
    cursor = None
    for _ in range(100):
        params = {"space": space, "repo": did, "collection": collection, "limit": 100}
        if cursor:
            params["cursor"] = cursor
        page = pds.call("GET", "com.atproto.space.listRecords", token=token, params=params)
        if any(item.get("collection") == collection and item.get("rkey") == rkey for item in page["records"]):
            return True
        cursor = page.get("cursor")
        if not cursor:
            return False
    raise SeedError("Refusing to scan an unexpectedly large demo repo")


def exercise_two_accounts(pds, space, accounts):
    """Exercise real Spaces CRUD through the isolated PDS using two demo sessions."""
    authority = accounts["01"]
    member = accounts["02"]
    member_did, member_token = member["did"], member["accessJwt"]
    profile_params = {"space": space, "repo": member_did, "collection": PROFILE, "rkey": "self"}
    own_profile = pds.call("GET", "com.atproto.space.getRecord", token=member_token, params=profile_params)
    if own_profile["value"].get("$type") != PROFILE:
        raise SeedError("Second member cannot read its own Space profile")
    if not record_in_list(pds, space, member_did, member_token, PROFILE, "self"):
        raise SeedError("Second member's profile is absent from its Space repo listing")
    try:
        pds.call("GET", "com.atproto.space.getRecord", params=profile_params)
    except ApiError as exc:
        if exc.status not in (401, 403, 404) and exc.code != "RepoNotFound":
            raise
    else:
        raise SeedError("Unauthenticated request read a permissioned profile")

    # Do not assume one member's OAuth/bearer session grants access to another
    # member's repo. The beta path requires a Space credential for that read.
    cross_read = "member token"
    try:
        pds.call("GET", "com.atproto.space.getRecord", token=authority["accessJwt"], params=profile_params)
    except ApiError as exc:
        if exc.status not in (401, 403, 404) and exc.code != "RepoNotFound":
            raise
        cross_read = "Space credential required"

    rkey = tid_from_number((time.time_ns() // 1000 << 10) | 2)
    params = {"space": space, "repo": member_did, "collection": LISTING, "rkey": rkey}
    try:
        pds.call("GET", "com.atproto.space.getRecord", token=member_token, params=params)
    except ApiError as exc:
        if exc.status != 404 and exc.code not in ("RecordNotFound", "RepoNotFound"):
            raise
    else:
        raise SeedError("Temporary test record key already exists")
    profile_uri = record_uri(space, member_did, PROFILE, "self")
    record = {"$type": LISTING, "profile": profile_uri, "headline": "Disposable test", "status": "off"}
    created = False
    try:
        pds.call("POST", "com.atproto.space.putRecord", {**params, "record": record, "validate": False}, token=member_token)
        created = True
        if pds.call("GET", "com.atproto.space.getRecord", token=member_token, params=params)["value"] != record:
            raise SeedError("Second member's created record did not read back")
        if not record_in_list(pds, space, member_did, member_token, LISTING, rkey):
            raise SeedError("Created record did not appear in the Space repo listing")
        changed = {**record, "headline": "Disposable test updated", "testFutureField": "preserve"}
        pds.call("POST", "com.atproto.space.putRecord", {**params, "record": changed, "validate": False}, token=member_token)
        if pds.call("GET", "com.atproto.space.getRecord", token=member_token, params=params)["value"] != changed:
            raise SeedError("Second member's updated record did not read back")
    finally:
        if created:
            pds.call("POST", "com.atproto.space.deleteRecord", params, token=member_token)
    try:
        pds.call("GET", "com.atproto.space.getRecord", token=member_token, params=params)
    except ApiError as exc:
        if exc.status != 404 and exc.code not in ("RecordNotFound", "RepoNotFound"):
            raise
    else:
        raise SeedError("Deleted test record remained readable")
    if record_in_list(pds, space, member_did, member_token, LISTING, rkey):
        raise SeedError("Deleted test record remained in the Space repo listing")
    return cross_read


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the lab and existing accounts without writing")
    parser.add_argument("--check-config", action="store_true", help="Check stopped lab container settings before restart")
    parser.add_argument("--exercise", action="store_true", help="Exercise two seeded fictional accounts and remove the test record")
    args = parser.parse_args()
    if args.check_config:
        base, _ = inspect_lab(require_running=False)
        print(f"Safe lab container settings checked for {base}.")
        return
    fixture_pack = json.loads(FIXTURES.read_text(encoding="utf-8"))
    fixtures = fixture_pack["accounts"]
    if fixture_pack["version"] != 1 or [item["id"] for item in fixtures] != [f"{i:02d}" for i in range(1, 11)]:
        raise SeedError("The fixture pack must contain exactly ten numbered demo accounts")
    base, admin = inspect_lab()
    pds = PDS(base)
    pds.ready()
    accounts = preflight_accounts(pds, admin, fixtures)
    if args.exercise:
        if len(accounts) != 10:
            raise SeedError("Run the fictional seed before exercising two accounts")
        space = space_uri(accounts["01"]["did"])
        cross_read = exercise_two_accounts(pds, space, accounts)
        print(f"Two-account Space CRUD and removal passed; cross-member read: {cross_read}.")
        return
    if args.check:
        print(f"Safe disposable lab at {base}; {len(accounts)} of 10 demo accounts exist; no other accounts found.")
        return
    accounts = create_missing_accounts(pds, admin, fixtures, accounts)
    space, changed = seed(pds, fixtures, accounts)
    verify_demo_video(pds, space, accounts)
    config_path = write_local_config(base, space, accounts["01"]["did"], accounts)
    print(f"Loaded 10 fictional profiles and 10 listings into {space} ({changed} new records); video readback verified.")
    print(f"Local client config: {config_path}")


if __name__ == "__main__":
    try:
        main()
    except (SeedError, KeyError, ValueError, OSError) as exc:
        print(f"seed-demo: {exc}", file=sys.stderr)
        sys.exit(1)
