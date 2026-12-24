import { assertEquals, assertThrows } from "jsr:@std/assert";
import { mediaView, move, portableRecords, requireSquare, videoDurationMs, writeMedia } from "./assistant-home.ts";

Deno.test("the assistant profile writer makes owner records with stable member identities", async () => {
  const state = {
    households: [{ id: "hh_1", kind: "single", display_name: "Fay", about: "Hello", picture: "",
      people: [{ id: "p_1", name: "Fay", age: 28, genders: ["Woman"], boundaries: [], interests: [] }] }],
    listings: [{ id: "li_1", household_id: "hh_1", meet: ["Man"], open_to: ["dating"], where: ["vrchat"],
      headline: "Fay in VR", note: "", boundaries: [], when: { kind: "open" }, status: "on",
      created_at: "2026-11-25T00:00:00Z" }],
  };
  const records = await portableRecords(state, "p_1", "did:plc:abcdefghijklmnopqrstuvwx",
    "at:space/did:plc:abcdefghijklmnopqrstuvwx/com.opendatingprotocol.datingSpace/profile");
  assertEquals(records.profile.$type, "com.opendatingprotocol.profile");
  assertEquals((records.profile.people as Record<string, unknown>[])[0]?.memberKey, records.ownerMemberKey);
  assertEquals(records.listing.createdBy, "https://cherishly.love");
});

Deno.test("profile media keeps the same limits and ordered lead picture", () => {
  const blob = { $type: "blob", ref: { $link: "bafy-picture" }, mimeType: "image/png", size: 100 };
  const first = { image: blob, kind: "avatar", alt: "Fay" };
  const second = { image: { ...blob, ref: { $link: "bafy-second" } }, kind: "photo", alt: "Fay outside" };
  const profile = writeMedia({ $type: "com.opendatingprotocol.profile" }, [first, second], []);
  assertEquals(profile.picture, blob);
  assertEquals(mediaView(profile).pictures.map((item) => item.cid), ["bafy-picture", "bafy-second"]);
  assertEquals(move([first, second], 1, 0), [second, first]);
  assertThrows(() => writeMedia(profile, [], [{ video: blob, poster: blob, durationMs: 1000 }]));
});

Deno.test("assistant pictures must already be square", () => {
  const png = new Uint8Array(24);
  new DataView(png.buffer).setUint32(0, 0x89504e47);
  new DataView(png.buffer).setUint32(16, 320);
  new DataView(png.buffer).setUint32(20, 320);
  requireSquare(png, "image/png");
  new DataView(png.buffer).setUint32(20, 200);
  assertThrows(() => requireSquare(png, "image/png"));
});

Deno.test("video length comes from the file, not from the assistant's claim", () => {
  const mp4 = new Uint8Array(40);
  mp4.set([0x6d, 0x76, 0x68, 0x64], 4); // mvhd, version 0
  const view = new DataView(mp4.buffer);
  view.setUint32(20, 1000); // timescale
  view.setUint32(24, 29_500); // duration
  assertEquals(videoDurationMs(mp4, "video/mp4"), 29_500);
});
