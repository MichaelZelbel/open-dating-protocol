import copy
import base64
import hashlib
import json
import re
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker


ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


PROFILE_SCHEMA = read("spec/profile.schema.json")
LISTING_SCHEMA = read("spec/listing.schema.json")
COUPLE = read("spec/examples/profile.json")
SINGLE = read("spec/examples/single-profile.json")
VIDEO_PROFILE = read("spec/examples/video-profile.json")
LISTING = read("spec/examples/listing.json")
PROFILE_LEXICON = read("lexicons/com/opendatingprotocol/profile.json")
LISTING_LEXICON = read("lexicons/com/opendatingprotocol/listing.json")
DEFS_LEXICON = read("lexicons/com/opendatingprotocol/defs.json")
SPACE_PROPOSAL = read("spec/dating-space.proposal.json")
DEMO_FIXTURES = read("fixtures/demo-profiles.json")


DEMO_BLOB = {
    "$type": "blob", "ref": {"$link": "bafkreidemo"},
    "mimeType": "image/png", "size": 512,
}


class DraftRecordTests(unittest.TestCase):
    def setUp(self):
        self.profile = Draft202012Validator(PROFILE_SCHEMA, format_checker=FormatChecker())
        self.listing = Draft202012Validator(LISTING_SCHEMA, format_checker=FormatChecker())

    def test_design_schemas_are_valid(self):
        Draft202012Validator.check_schema(PROFILE_SCHEMA)
        Draft202012Validator.check_schema(LISTING_SCHEMA)

    def test_single_and_couple_examples_are_valid_without_member_dids(self):
        self.profile.validate(SINGLE)
        self.profile.validate(COUPLE)
        self.assertEqual(len(SINGLE["people"]), 1)
        self.assertEqual(len(COUPLE["people"]), 2)
        self.assertTrue(all("did" not in person for person in COUPLE["people"]))

    def test_short_video_example_and_limits(self):
        self.profile.validate(VIDEO_PROFILE)
        self.assertNotIn("videos", SINGLE)
        item = VIDEO_PROFILE["videos"][0]
        video = (ROOT / "fixtures/demo-clip.mp4").read_bytes()
        self.assertEqual(video[4:8], b"ftyp")
        self.assertEqual(item["video"]["size"], len(video))
        cid = "b" + base64.b32encode(bytes([1, 85, 18, 32]) + hashlib.sha256(video).digest()).decode().lower().rstrip("=")
        self.assertEqual(item["video"]["ref"]["$link"], cid)
        self.assertEqual(PROFILE_LEXICON["defs"]["main"]["record"]["properties"]["videos"]["maxLength"], 3)
        self.assertEqual(PROFILE_LEXICON["defs"]["profileVideo"]["properties"]["video"]["maxSize"], 16777216)
        for change in (
            {"durationMs": 30001},
            {"durationMs": 0},
            {"video": {**item["video"], "size": 16777217}},
            {"video": {**item["video"], "mimeType": "text/plain"}},
            {"poster": {**item["poster"], "mimeType": "video/mp4"}},
        ):
            invalid = copy.deepcopy(VIDEO_PROFILE)
            invalid["videos"][0].update(change)
            self.assertFalse(self.profile.is_valid(invalid), change)
        missing_poster = copy.deepcopy(VIDEO_PROFILE)
        del missing_poster["videos"][0]["poster"]
        self.assertFalse(self.profile.is_valid(missing_poster))
        too_many = copy.deepcopy(VIDEO_PROFILE)
        too_many["videos"] *= 4
        self.assertFalse(self.profile.is_valid(too_many))

    def test_listing_example_covers_current_cherishly_choices(self):
        self.listing.validate(LISTING)
        for field in ("meet", "coupleMix", "openTo", "where", "city", "radiusKm", "headline", "note", "boundaries", "timing", "status"):
            self.assertIn(field, LISTING)

    def test_other_clients_can_write_a_sparse_listing(self):
        self.listing.validate({"$type": "com.opendatingprotocol.listing", "profile": LISTING["profile"]})
        self.assertEqual(LISTING_LEXICON["defs"]["main"]["record"]["required"], ["profile"])

    def test_invalid_age_and_non_space_pointer_are_rejected(self):
        minor = copy.deepcopy(SINGLE)
        minor["people"][0]["age"] = 17
        self.assertFalse(self.profile.is_valid(minor))
        bad_pointer = {**LISTING, "profile": "https://example.com/profile"}
        self.assertFalse(self.listing.is_valid(bad_pointer))

    def test_unknown_optional_fields_are_accepted_by_draft_schema(self):
        extended = {**SINGLE, "futureSharedField": {"value": "sample"}}
        self.profile.validate(extended)

    def test_ordered_gallery_and_legacy_lead_image(self):
        gallery = copy.deepcopy(SINGLE)
        gallery["images"] = [
            {"image": DEMO_BLOB, "kind": "avatar", "alt": "Fictional test image one"},
            {"image": DEMO_BLOB, "kind": "game-character", "alt": "Fictional test image two"},
        ]
        gallery["picture"] = gallery["images"][0]["image"]
        gallery["pictureKind"] = gallery["images"][0]["kind"]
        self.profile.validate(gallery)
        self.assertEqual(PROFILE_LEXICON["defs"]["main"]["record"]["properties"]["images"]["maxLength"], 12)
        gallery["images"] *= 7
        self.assertFalse(self.profile.is_valid(gallery))
        gallery["images"] = [{"image": {**DEMO_BLOB, "mimeType": "video/mp4"}}]
        self.assertFalse(self.profile.is_valid(gallery))

    def test_ten_fictional_fixtures_cover_different_profile_shapes(self):
        items = DEMO_FIXTURES["accounts"]
        self.assertEqual(len(items), 10)
        self.assertEqual([item["id"] for item in items], [f"{number:02d}" for number in range(1, 11)])
        self.assertEqual({item["profile"]["kind"] for item in items}, {"single", "couple", "group"})
        self.assertTrue(any(len(item["imageKinds"]) > 1 for item in items))
        self.assertTrue(any(len(item["imageKinds"]) == 0 for item in items))
        self.assertEqual([item["id"] for item in items if item.get("demoVideo")], ["03"])
        for item in items:
            self.profile.validate(item["profile"])
            listing = {
                "$type": "com.opendatingprotocol.listing",
                "profile": "at:space/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/com.opendatingprotocol.datingSpace/demo/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.profile/self",
                **item["listing"],
            }
            self.listing.validate(listing)

    def test_lexicons_and_design_schemas_name_the_same_fields(self):
        self.assertEqual(PROFILE_LEXICON["id"], "com.opendatingprotocol.profile")
        self.assertEqual(LISTING_LEXICON["id"], "com.opendatingprotocol.listing")
        self.assertEqual(DEFS_LEXICON["id"], "com.opendatingprotocol.defs")
        self.assertEqual(SPACE_PROPOSAL["id"], "com.opendatingprotocol.datingSpace")
        self.assertEqual(SPACE_PROPOSAL["defs"]["main"]["type"], "space")
        self.assertEqual(set(SPACE_PROPOSAL["defs"]["main"]["collections"]), {PROFILE_LEXICON["id"], LISTING_LEXICON["id"]})
        self.assertEqual(PROFILE_LEXICON["defs"]["main"]["key"], "literal:self")
        self.assertEqual(LISTING_LEXICON["defs"]["main"]["key"], "tid")
        for schema, lexicon in ((PROFILE_SCHEMA, PROFILE_LEXICON), (LISTING_SCHEMA, LISTING_LEXICON)):
            self.assertEqual(
                set(schema["properties"]) - {"$type"},
                set(lexicon["defs"]["main"]["record"]["properties"]),
            )

    def test_no_mandatory_group_identity_or_app_claims(self):
        person = PROFILE_LEXICON["defs"]["person"]
        self.assertNotIn("did", person.get("required", []))
        self.assertNotIn("memberDids", PROFILE_LEXICON["defs"]["main"]["record"]["properties"])
        for app_only in ("verified", "lastActive", "joined", "messages", "likes"):
            self.assertNotIn(app_only, PROFILE_LEXICON["defs"]["main"]["record"]["properties"])

    def test_example_marker_is_an_optional_boolean_on_both_records(self):
        # Unlike a client's own activity claims, this one says the record is not a
        # real person, so a reader can refuse to present it as one.
        for lexicon, schema in ((PROFILE_LEXICON, PROFILE_SCHEMA), (LISTING_LEXICON, LISTING_SCHEMA)):
            record = lexicon["defs"]["main"]["record"]
            self.assertEqual(record["properties"]["example"]["type"], "boolean")
            self.assertNotIn("example", record.get("required", []))
            self.assertEqual(schema["properties"]["example"]["type"], "boolean")
            self.assertNotIn("example", schema.get("required", []))
        self.profile.validate({"$type": "com.opendatingprotocol.profile", "kind": "single",
                               "displayName": "Example: Kit", "example": True,
                               "people": [{"name": "Kit"}]})

    def test_the_shared_words_are_the_words_the_sample_app_writes(self):
        # Cherry Seed keeps a word as `talk_flirt` and writes it into a record as `talk-flirt`.
        spec = (ROOT / "spec/PROTOCOL.md").read_text(encoding="utf-8")
        app = (ROOT / "apps/cherry-seed/src/protocol/actions.ts").read_text(encoding="utf-8")
        for field, name in (("where", "place"), ("openTo", "openTo"), ("coupleMix", "mix")):
            row = re.search(rf"^\| `{field}` \| (.+) \|$", spec, re.M).group(1)
            words = re.search(rf"^const {name} = z\.enum\(\[(.+?)\]\)", app, re.M | re.S).group(1)
            with self.subTest(field=field):
                self.assertEqual(sorted(re.findall(r"`([^`]+)`", row)),
                                 sorted(word.replace("_", "-") for word in re.findall(r'"([^"]+)"', words)))

    def test_every_demo_fixture_is_marked_and_named_as_an_example(self):
        for item in DEMO_FIXTURES["accounts"]:
            self.assertIs(item["profile"]["example"], True)
            self.assertIs(item["listing"]["example"], True)
            self.assertTrue(item["profile"]["displayName"].startswith("Example: "))
            self.assertTrue(item["listing"]["headline"].startswith("Fictional example: "))
            self.assertEqual(item["listing"]["createdBy"], "https://opendatingprotocol.com")


if __name__ == "__main__":
    unittest.main()
