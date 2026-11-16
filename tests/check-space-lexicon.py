"""Check the Spaces proposal's type shape until the stable builder supports it.

The stable @atproto/lex 0.4.8 builder rejects defs.main.type="space".
This check follows the current Spaces proposal's Space type declaration table:
https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md#space-type-declarations
"""

import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
LEXICONS = ROOT / "lexicons" / "com" / "opendatingprotocol"
NSID = re.compile(r"^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*\.[a-z][a-z0-9]+$")


def fail(message: str) -> None:
    raise SystemExit(f"Invalid Spaces type declaration: {message}")


published = json.loads((LEXICONS / "datingSpace.json").read_text(encoding="utf-8"))
proposal = json.loads((ROOT / "spec" / "dating-space.proposal.json").read_text(encoding="utf-8"))

if published.get("lexicon") != 1:
    fail("lexicon must be 1")
if published.get("id") != "com.opendatingprotocol.datingSpace":
    fail("unexpected NSID")
if set(published.get("defs", {})) != {"main"}:
    fail("the space type must be the sole main definition")
main = published["defs"]["main"]
if set(main) - {"type", "description", "key", "title", "title:lang", "collections"}:
    fail("unrecognized type field")
if main.get("type") != "space" or main.get("key") != "any":
    fail("expected a space type with an any key")
for field in ("description", "title"):
    if field in main and (not isinstance(main[field], str) or not main[field].strip()):
        fail(f"{field} must be a nonempty string")
if "title:lang" in main and (
    not isinstance(main["title:lang"], dict)
    or any(not isinstance(value, str) or not value.strip() for value in main["title:lang"].values())
):
    fail("title:lang must map language codes to nonempty strings")
collections = main.get("collections")
if not isinstance(collections, list) or not collections or any(not isinstance(item, str) for item in collections):
    fail("collections must be a nonempty list of NSIDs")
if len(collections) != len(set(collections)):
    fail("collections must not contain duplicates")
for collection in collections:
    if not isinstance(collection, str) or not NSID.fullmatch(collection) or "*" in collection:
        fail(f"invalid collection NSID: {collection!r}")
    path = LEXICONS / f"{collection.rsplit('.', 1)[-1]}.json"
    if not path.is_file():
        fail(f"collection has no local Lexicon: {collection}")
    record = json.loads(path.read_text(encoding="utf-8"))
    if record.get("id") != collection or record.get("defs", {}).get("main", {}).get("type") != "record":
        fail(f"collection does not resolve to a record Lexicon: {collection}")
for field in ("type", "key", "collections"):
    if proposal.get("defs", {}).get("main", {}).get(field) != main[field]:
        fail(f"proposal and published declaration differ in {field}")
print("Spaces alpha type declaration and proposed collection contract are valid")
