"""Check the Spaces proposal's type shape until the stable builder supports it.

The stable @atproto/lex 0.4.8 builder rejects defs.main.type="space".
This check follows the current Spaces proposal's Space type declaration table:
https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md#space-type-declarations
"""

import base64
import hashlib
import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
LEXICONS = ROOT / "lexicons" / "com" / "opendatingprotocol"
NSID = re.compile(r"^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*\.[a-zA-Z][a-zA-Z0-9]*$")


def fail(message: str) -> None:
    raise SystemExit(f"Invalid Spaces type declaration: {message}")


proposal = json.loads((ROOT / "spec" / "dating-space.proposal.json").read_text(encoding="utf-8"))


def check_space(name: str, expected_id: str, proposal) -> dict:
    published = json.loads((LEXICONS / f"{name}.json").read_text(encoding="utf-8"))
    if published.get("lexicon") != 1:
        fail("lexicon must be 1")
    if published.get("id") != expected_id:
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
    if proposal is not None:
        for field in ("type", "key", "collections"):
            if proposal.get("defs", {}).get("main", {}).get(field) != main[field]:
                fail(f"proposal and published declaration differ in {field}")
    return main


check_space("datingSpace", "com.opendatingprotocol.datingSpace", proposal)
chat_space = check_space("chatSpace", "com.opendatingprotocol.chatSpace", None)
if chat_space["collections"] != ["com.opendatingprotocol.chat", "com.opendatingprotocol.chatMessage"]:
    fail("chatSpace must hold exactly the chat and chatMessage collections")

# ---- Chat records: the commitment, the record shape, the examples ----

PREFIX = "com.opendatingprotocol.chat.v1\n"
TID = re.compile(r"^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$")
DATETIME = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$")
FORBIDDEN_FIELDS = {"did", "handle", "name", "url", "uri", "link", "picture", "image", "displayName"}


def commitment(secret: str, did: str) -> str:
    digest = hashlib.sha256(f"{PREFIX}{secret}\n{did}".encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def chat_fail(message: str) -> None:
    raise SystemExit(f"Invalid chat record: {message}")


def graphemes(text: str) -> int:
    # Close enough for the check: code points, not joined sequences.
    return len(text)


def validate(record: dict, lexicon_name: str) -> None:
    """Check a record against a local record Lexicon (the subset these two Lexicons use)."""
    lexicon = json.loads((LEXICONS / f"{lexicon_name}.json").read_text(encoding="utf-8"))
    schema = lexicon["defs"]["main"]["record"]
    if record.get("$type") != lexicon["id"]:
        chat_fail(f"$type must be {lexicon['id']}")
    props = schema["properties"]
    for name in record:
        if name != "$type" and name in FORBIDDEN_FIELDS:
            chat_fail(f"field {name} may not appear: the other side is never named, linked or identified")
        if name != "$type" and name not in props:
            chat_fail(f"unknown field {name}")
    for name in schema["required"]:
        if name not in record:
            chat_fail(f"missing {name}")
    for name, value in record.items():
        if name == "$type":
            continue
        spec = props[name]
        kind = spec["type"]
        if kind == "boolean":
            ok = isinstance(value, bool)
        elif kind == "integer":
            ok = isinstance(value, int) and not isinstance(value, bool)
            if ok and not spec.get("minimum", value) <= value <= spec.get("maximum", value):
                chat_fail(f"{name} out of range")
        else:
            ok = isinstance(value, str)
        if not ok:
            chat_fail(f"{name} has the wrong type")
        if kind == "string":
            if len(value) < spec.get("minLength", 0) and len(value.encode("utf-8")) < spec.get("minLength", 0):
                chat_fail(f"{name} too short")
            if len(value.encode("utf-8")) > spec.get("maxLength", 10**9):
                chat_fail(f"{name} over its byte limit")
            if graphemes(value) > spec.get("maxGraphemes", 10**9):
                chat_fail(f"{name} over its character limit")
            if spec.get("format") == "datetime" and not DATETIME.fullmatch(value):
                chat_fail(f"{name} is not a datetime")
            if spec.get("format") == "tid" and not TID.fullmatch(value):
                chat_fail(f"{name} is not a TID")
    if lexicon_name == "chat":
        for name in ("mine", "peer", "own"):
            if name in record and not re.fullmatch(r"[A-Za-z0-9_-]{43}", record[name]):
                chat_fail(f"{name} must be 43 base64url characters")
        if record.get("blocked") and "mine" in record:
            chat_fail("a blocked chat must not keep the owner's secret")
        if "own" in record and not record.get("blocked"):
            chat_fail("own is only for a blocked chat")
    if lexicon_name == "chatMessage":
        if "person" in record and not record["mine"]:
            chat_fail("person is only for messages written by the owner's side")
        if "speaker" in record and record["mine"]:
            chat_fail("speaker is only for messages written by the other side")


def expect_refused(record: dict, lexicon_name: str, label: str) -> None:
    try:
        validate(record, lexicon_name)
    except SystemExit:
        return
    fail(f"a record that must be refused was accepted: {label}")


vector = json.loads((ROOT / "tests" / "chat-commitment-vector.json").read_text(encoding="utf-8"))
if commitment(vector["secret"], vector["did"]) != vector["peer"]:
    fail("the chat commitment does not match the test vector")
if len(base64.urlsafe_b64decode(vector["secret"] + "=")) != 32:
    fail("the test vector secret must be 32 bytes")

examples = [json.loads((ROOT / "spec" / "examples" / f"{n}.json").read_text(encoding="utf-8"))
            for n in ("chat", "chat-blocked", "chat-couple")]
for example in examples:
    chat_record = example["chat"]["record"]
    validate(chat_record, "chat")
    if not TID.fullmatch(example["chat"]["rkey"]):
        chat_fail("chat key must be a TID")
    keys = set()
    for message in example["messages"]:
        validate(message["record"], "chatMessage")
        if message["record"]["chat"] != example["chat"]["rkey"]:
            chat_fail("a message points to another chat")
        if not TID.fullmatch(message["rkey"]) or message["rkey"] in keys:
            chat_fail("message keys must be unique TIDs")
        keys.add(message["rkey"])
if "blocked" not in examples[1]["chat"]["record"] or "mine" in examples[1]["chat"]["record"]:
    fail("the blocked example must set blocked and drop mine")
if not {"peer", "own"} <= examples[1]["chat"]["record"].keys():
    fail("the blocked example must keep both commitments")

good_chat = examples[0]["chat"]["record"]
good_message = examples[0]["messages"][0]["record"]
for forbidden in ("did", "handle", "name", "url"):
    expect_refused({**good_chat, forbidden: "x"}, "chat", f"chat with {forbidden}")
    expect_refused({**good_message, forbidden: "x"}, "chatMessage", f"message with {forbidden}")
expect_refused({**good_message, "text": "a" * 2001}, "chatMessage", "message over 2000 characters")
expect_refused({**good_message, "text": "\U0001F600" * 2001}, "chatMessage", "message over the byte limit")
validate({**good_message, "text": "\U0001F600" * 2000}, "chatMessage")
validate({**good_message, "text": "a" * 2000}, "chatMessage")
expect_refused({**good_message, "mine": False, "person": "me"}, "chatMessage", "person on the other side's message")
validate({k: v for k, v in good_chat.items() if k != "peer"}, "chat")  # the other side has no account yet
expect_refused({k: v for k, v in good_chat.items() if k != "app"}, "chat", "chat without app")
expect_refused({**good_chat, "blocked": True}, "chat", "blocked chat that kept its secret")
expect_refused({**good_chat, "own": vector["peer"]}, "chat", "own in a chat that is not blocked")
expect_refused({**examples[1]["chat"]["record"], "own": "short"}, "chat", "own that is no commitment")
expect_refused({**good_chat, "note": "n" * 4001}, "chat", "note over its limit")
# A peer that is well formed but is not the commitment of the test vector's secret and DID.
if good_chat["peer"] == vector["peer"] or commitment(vector["secret"], "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") == vector["peer"]:
    fail("the commitment must depend on the DID")
if commitment(vector["secret"][:-1] + "B", vector["did"]) == vector["peer"]:
    fail("the commitment must depend on the secret")

print("Spaces type declarations, chat records and the commitment test vector are valid")
