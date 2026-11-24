import { describe, expect, it } from "vitest";
import { requireRecordIdentity } from "./reader";

describe("Space record proof boundary", () => {
  const uri = "at://did:plc:authority/space/com.opendatingprotocol.datingSpace/main/did:plc:alice/com.opendatingprotocol.profile/self";
  it("rejects missing proof fields", () => {
    expect(() => requireRecordIdentity({}, uri)).toThrow("missing proof");
    expect(() => requireRecordIdentity({ uri }, uri)).toThrow("missing proof");
    expect(() => requireRecordIdentity({ cid: "bafy" }, uri)).toThrow("missing proof");
  });
  it("rejects another account's record", () => {
    expect(() => requireRecordIdentity({ uri: uri.replace("alice", "bob"), cid: "bafy" }, uri))
      .toThrow("another account");
  });
});
