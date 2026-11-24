import { assertEquals } from "jsr:@std/assert@1";
import { joinedMemberAppearsLater, ownerMemberIndex } from "./member-mapping.ts";

Deno.test("a couple profile maps its signed-in owner in second position", () => {
  const source = [
    { memberKey: "other", name: "Partner", age: 32 },
    { memberKey: "owner", name: "Owner", age: 35 },
  ];
  assertEquals(ownerMemberIndex(source, "owner"), 1);
  assertEquals(ownerMemberIndex(source, ""), -1);
  assertEquals(joinedMemberAppearsLater(source, 0, ["owner"]), true);
});

Deno.test("ambiguous or unmatched owner is rejected instead of using first position", () => {
  const source = [
    { memberKey: "a", name: "Other", age: 30 },
    { memberKey: "b", name: "Unknown", age: 40 },
  ];
  assertEquals(ownerMemberIndex(source, "owner"), -1);
  assertEquals(ownerMemberIndex([
    { memberKey: "a", name: "Owner", age: 35 },
    { memberKey: "b", name: "Owner", age: 35 },
  ], "owner"), -1);
  assertEquals(ownerMemberIndex([
    { memberKey: "owner", name: "Same", age: 35 },
    { memberKey: "other", name: "Same", age: 35 },
  ], "owner"), 0);
});
