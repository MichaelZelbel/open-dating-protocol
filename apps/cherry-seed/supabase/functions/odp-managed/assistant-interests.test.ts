import { assertEquals } from "jsr:@std/assert@1";
import { patchProfileInterests } from "./assistant-interests.ts";

const profile = {
  $type: "com.opendatingprotocol.profile",
  about: "The owner wrote this",
  people: [
    { memberKey: "one", interests: [{ value: " chess ", extension: true }], name: "First" },
    { memberKey: "two", interests: [{ value: "Music" }], name: "Second" },
  ],
};

Deno.test("portable interest updates touch exactly the intended member and preserve metadata", () => {
  const patch = patchProfileInterests(profile, [{ memberKey: "one", previous: ["Chess"], interests: ["Chess", "Hiking"] }]);
  assertEquals(patch?.changed, true);
  assertEquals(patch?.profile, {
    ...profile,
    people: [{ ...profile.people[0], interests: [{ value: "Chess", extension: true }, { value: "Hiking" }] }, profile.people[1]],
  });
});

Deno.test("a stale source refuses an edit while a retry can repair only the projection", () => {
  assertEquals(patchProfileInterests(profile, [{ memberKey: "one", previous: ["Music"], interests: ["Hiking"] }]), null);
  assertEquals(patchProfileInterests(profile, [{ memberKey: "unknown", previous: [], interests: ["Hiking"] }]), null);
  const alreadyWritten = patchProfileInterests(profile, [{ memberKey: "one", previous: ["Music"], interests: ["Chess"] }]);
  assertEquals(alreadyWritten?.changed, false);
  assertEquals(alreadyWritten?.profile, profile);
});
