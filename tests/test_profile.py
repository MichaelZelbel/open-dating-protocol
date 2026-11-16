import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator


ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "spec/profile.schema.json").read_text(encoding="utf-8"))
EXAMPLE = json.loads((ROOT / "spec/examples/profile.json").read_text(encoding="utf-8"))


class DraftProfileTests(unittest.TestCase):
    def setUp(self):
        self.validator = Draft202012Validator(SCHEMA)

    def test_schema_is_valid(self):
        Draft202012Validator.check_schema(SCHEMA)

    def test_example_is_valid(self):
        self.validator.validate(EXAMPLE)

    def test_group_requires_member_dids(self):
        group = {**EXAMPLE, "kind": "group"}
        self.assertFalse(self.validator.is_valid(group))

    def test_person_cannot_claim_group_members(self):
        person = {**EXAMPLE, "memberDids": ["did:plc:alice", "did:plc:bob"]}
        self.assertFalse(self.validator.is_valid(person))


if __name__ == "__main__":
    unittest.main()
