import json
import base64
import hashlib
import struct
import tempfile
import unittest
import zlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from tools import seed_demo


class SeedSafetyTests(unittest.TestCase):
    def test_local_config_contains_connection_contract_without_credentials(self):
        accounts = {
            "01": {"handle": "odp-demo-01.test", "accessJwt": "secret-one"},
            "02": {"handle": "odp-demo-02.test", "accessJwt": "secret-two"},
        }
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(seed_demo, "LOCAL_CONFIG", Path(temp) / "lab" / "space-config.json"):
                path = seed_demo.write_local_config(
                    "http://127.0.0.1:31337", "at://did:plc:test/space/com.opendatingprotocol.datingSpace/demo",
                    "did:plc:test", accounts,
                )
                data = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(set(data), {"pdsUrl", "spaceUri", "authorityDid", "memberHandles"})
                self.assertEqual(data["memberHandles"], ["odp-demo-01.test", "odp-demo-02.test"])
                self.assertNotIn("secret", path.read_text(encoding="utf-8"))
                with self.assertRaisesRegex(seed_demo.SeedError, "non-local"):
                    seed_demo.write_local_config("https://pds.opendatingprotocol.com", data["spaceUri"],
                                                 data["authorityDid"], accounts)

    def test_two_account_exercise_deletes_its_temporary_record(self):
        space = "at://did:plc:authority/space/com.opendatingprotocol.datingSpace/demo"
        member_did = "did:plc:member"
        profile_uri = seed_demo.record_uri(space, member_did, seed_demo.PROFILE, "self")
        records = {profile_uri: {"$type": seed_demo.PROFILE, "displayName": "Test"}}
        class FakePDS:
            def call(self, method, nsid, payload=None, token=None, params=None):
                params = params or payload or {}
                uri = seed_demo.record_uri(space, params.get("repo", ""), params.get("collection", ""), params.get("rkey", ""))
                if nsid == "com.atproto.space.getRecord":
                    if token in (None, "authority"):
                        raise seed_demo.ApiError(403, '{"error":"Forbidden"}')
                    if uri not in records:
                        raise seed_demo.ApiError(404, '{"error":"RecordNotFound"}')
                    return {"value": records[uri]}
                if nsid == "com.atproto.space.listRecords":
                    return {"records": [{"collection": params["collection"], "rkey": key.rsplit("/", 1)[1],
                                         "value": value} for key, value in records.items()
                                        if f"/{params['collection']}/" in key]}
                if nsid == "com.atproto.space.putRecord":
                    records[uri] = payload["record"]
                    return {"uri": uri}
                if nsid == "com.atproto.space.deleteRecord":
                    del records[uri]
                    return {}
                raise AssertionError(nsid)

        accounts = {"01": {"did": "did:plc:authority", "accessJwt": "authority"},
                    "02": {"did": member_did, "accessJwt": "member"}}
        self.assertEqual(seed_demo.exercise_two_accounts(FakePDS(), space, accounts), "Space credential required")
        self.assertEqual(records, {profile_uri: {"$type": seed_demo.PROFILE, "displayName": "Test"}})

    def test_image_is_a_deterministic_valid_png(self):
        image = seed_demo.synthetic_png("01", 1)
        self.assertEqual(image, seed_demo.synthetic_png("01", 1))
        self.assertNotEqual(image, seed_demo.synthetic_png("01", 2))
        self.assertTrue(image.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(struct.unpack("!2I", image[16:24]), (64, 64))
        self.assertEqual(len(zlib.decompress(image[41:-16])), 64 * (1 + 64 * 3))

    def test_listing_keys_are_valid_and_distinct_tids(self):
        keys = [seed_demo.listing_tid(f"{i:02d}") for i in range(1, 11)]
        self.assertEqual(len(set(keys)), 10)
        self.assertTrue(all(len(key) == 13 and set(key) <= set(seed_demo.TID_ALPHABET) for key in keys))

    def test_video_fixture_is_real_mp4_and_upload_uses_video_type(self):
        data = seed_demo.DEMO_VIDEO.read_bytes()
        self.assertGreater(len(data), 10000)
        self.assertEqual(data[4:8], b"ftyp")
        cid = "b" + base64.b32encode(bytes([1, 85, 18, 32]) + hashlib.sha256(data).digest()).decode().lower().rstrip("=")

        calls = []
        class FakePDS:
            def call(self, method, nsid, payload=None, token=None, content_type=None):
                calls.append((method, nsid, payload, token, content_type))
                return {"blob": {"$type": "blob", "ref": {"$link": cid}, "mimeType": "video/mp4", "size": len(payload)}}

        self.assertEqual(seed_demo.upload_demo_video(FakePDS(), "token")["ref"]["$link"], cid)
        self.assertEqual(calls, [("POST", "com.atproto.repo.uploadBlob", data, "token", "video/mp4")])

    def test_public_port_binding_is_refused_before_any_api_write(self):
        container = {
            "Config": {"Labels": {"org.opendatingprotocol.alpha-lab": "true"}, "Image": seed_demo.IMAGE,
                       "Env": ["PDS_HOSTNAME=localhost", "PDS_DEV_MODE=true", "PDS_INVITE_REQUIRED=true",
                               "PDS_CRAWLERS=", "PDS_ADMIN_PASSWORD=test", "PDS_BLOB_UPLOAD_LIMIT=16777216"]},
            "State": {"Running": True},
            "HostConfig": {"NetworkMode": seed_demo.NETWORK,
                           "PortBindings": {"3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "31337"}]}},
            "Mounts": [{"Name": seed_demo.VOLUME, "Destination": "/pds"}],
            "NetworkSettings": {"Ports": {"3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "31337"}]},
                                "Networks": {seed_demo.NETWORK: {}}},
        }
        container["Name"] = seed_demo.NAME
        container["Config"]["Labels"] = {"org.opendatingprotocol.alpha-safe-lab": "true"}
        container["Config"]["Env"].append("PDS_DID_PLC_URL=http://odp-spaces-alpha-safe-plc:3000")
        bridge = {
            "Name": seed_demo.BRIDGE,
            "Config": {"Labels": {"org.opendatingprotocol.alpha-safe-lab": "true"}, "Entrypoint": ["node"], "Cmd": ["/proxy.js"]},
            "State": {"Running": True},
            "HostConfig": {"NetworkMode": "bridge",
                           "PortBindings": {"3001/tcp": [{"HostIp": "127.0.0.1", "HostPort": "31337"}]}},
            "Mounts": [{"Destination": "/proxy.js", "RW": False}],
            "NetworkSettings": {"Ports": {"3001/tcp": [{"HostIp": "127.0.0.1", "HostPort": "31337"}]},
                                "Networks": {"bridge": {}, seed_demo.NETWORK: {}}},
        }
        plc = {"Name": seed_demo.PLC, "Config": {"Labels": {"org.opendatingprotocol.alpha-safe-lab": "true"}},
               "State": {"Running": True}, "HostConfig": {"NetworkMode": seed_demo.NETWORK},
               "NetworkSettings": {"Ports": {"3000/tcp": None}, "Networks": {seed_demo.NETWORK: {}}}}
        pg = {"Name": seed_demo.PG, "Config": {"Labels": {"org.opendatingprotocol.alpha-safe-lab": "true"}},
              "State": {"Running": True}, "HostConfig": {"NetworkMode": seed_demo.NETWORK},
              "NetworkSettings": {"Ports": {"5432/tcp": None}, "Networks": {seed_demo.NETWORK: {}}}}
        result = SimpleNamespace(stdout=json.dumps([container, bridge, plc, pg]))
        network = SimpleNamespace(stdout=json.dumps([{"Internal": True,
                                                     "Labels": {"org.opendatingprotocol.alpha-safe-lab": "true"}}]))
        with patch.object(seed_demo.subprocess, "run", side_effect=[result, network]):
            with self.assertRaisesRegex(seed_demo.SeedError, "directly published"):
                seed_demo.inspect_lab()
        container["HostConfig"]["PortBindings"] = {}
        container["NetworkSettings"]["Networks"]["bridge"] = {}
        result = SimpleNamespace(stdout=json.dumps([container, bridge, plc, pg]))
        with patch.object(seed_demo.subprocess, "run", side_effect=[result, network]):
            with self.assertRaisesRegex(seed_demo.SeedError, "outbound network"):
                seed_demo.inspect_lab(require_running=False)
        del container["NetworkSettings"]["Networks"]["bridge"]
        container["Config"]["Env"][-1] = "PDS_DID_PLC_URL=https://plc.directory"
        result = SimpleNamespace(stdout=json.dumps([container, bridge, plc, pg]))
        with patch.object(seed_demo.subprocess, "run", side_effect=[result, network]):
            with self.assertRaisesRegex(seed_demo.SeedError, "local PLC"):
                seed_demo.inspect_lab(require_running=False)

    def test_non_demo_account_is_refused_before_creating_accounts(self):
        class FakePDS:
            def call(self, method, nsid, payload=None):
                raise seed_demo.ApiError(401, '{"error":"AuthenticationRequired"}')

            def repo_dids(self):
                return {"did:plc:someone-else"}

            def actor_accounts(self):
                return [{"did": "did:plc:someone-else", "handle": "another.test"}]

        with self.assertRaisesRegex(seed_demo.SeedError, "outside this fictional fixture set"):
            seed_demo.preflight_accounts(FakePDS(), "test-admin", [{"id": "01"}])

    def test_edited_record_is_not_overwritten(self):
        class FakePDS:
            def call(self, method, nsid, payload=None, token=None, params=None):
                if method == "POST":
                    raise AssertionError("Must not write over an edited record")
                return {"value": {"$type": "com.opendatingprotocol.profile", "displayName": "Edited"}}

        with self.assertRaisesRegex(seed_demo.SeedError, "Refusing to overwrite"):
            seed_demo.put_if_absent(FakePDS(), "at://example/space/demo", "did:plc:demo", "token",
                                    seed_demo.PROFILE, "self", {"displayName": "Fixture"})


if __name__ == "__main__":
    unittest.main()
