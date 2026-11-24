import { expect, test } from "vitest";
import { validateDatingRecord, validateListingTarget } from "./schema";

test("published profile Lexicon rejects invalid local records before PDS write", () => {
  expect(() => validateDatingRecord("com.opendatingprotocol.profile", {
    $type: "com.opendatingprotocol.profile", kind: "single", displayName: "🙂".repeat(50), people: [{ name: "A" }],
  })).toThrow();
  expect(() => validateDatingRecord("com.opendatingprotocol.profile", {
    $type: "com.opendatingprotocol.profile", kind: "single", displayName: "A", people: [{ name: "A" }],
  })).not.toThrow();
});

test("a listing cannot point to a different Space profile", () => {
  expect(() => validateListingTarget({ profile: "at://another" }, "at://expected"))
    .toThrow("another profile");
});
