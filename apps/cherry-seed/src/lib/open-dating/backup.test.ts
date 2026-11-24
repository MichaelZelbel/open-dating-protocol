// Zips and blobs only, no DOM. jsdom 20's Blob has no arrayBuffer() and fflate's zip does not
// round trip there, so this one file runs in Node, where both work as they do in a browser.
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { buildSpaceBackup } from "./backup";
import type { DatingSpace } from "./space";

describe("portable profile export", () => {
  it("includes image, video, distinct poster, caption and legacy blob refs", async () => {
    const ref = (cid: string, mimeType: string) => ({ ref: { $link: cid }, mimeType, size: 4 });
    const profile = {
      images: [{ image: ref("image-cid", "image/png") }],
      videos: [{ video: ref("video-cid", "video/mp4"), poster: ref("poster-cid", "image/png"),
        captions: ref("caption-cid", "text/vtt") }],
      picture: ref("legacy-cid", "image/webp"),
    };
    const space = {
      config: { spaceUri: "at://did:plc:authority/space/com.opendatingprotocol.datingSpace/main" },
      getProfile: async () => profile,
      listRecords: async () => [{ rkey: "2222222222222", value: { extension: ref("extra-cid", "image/jpeg") } }],
      getBlob: async () => new Blob(["data"]),
    } as unknown as DatingSpace;
    const archive = unzipSync(await buildSpaceBackup(space, "did:plc:alice"));
    const manifest = JSON.parse(strFromU8(archive["manifest.json"]!)) as { blobs: { cid: string; file: string }[] };
    expect(manifest.blobs.map((item) => item.cid).sort())
      .toEqual(["caption-cid", "extra-cid", "image-cid", "legacy-cid", "poster-cid", "video-cid"]);
    for (const item of manifest.blobs) expect(strFromU8(archive[item.file]!)).toBe("data");
  });
});
