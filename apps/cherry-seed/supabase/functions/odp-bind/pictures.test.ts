import { assertEquals } from "jsr:@std/assert@1";
import { handle } from "./index.ts";
import {
  gateKey,
  gatePictures,
  mayServe,
  mediaItems,
  namedPicture,
  namedVideo,
  pictureItems,
  pictureManifest,
  type Gate,
  type GateKind,
  type Gates,
  type MediaState,
} from "./pictures.ts";

const CID_A = "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq";
const CID_B = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const CID_V = "bafkreif7cvbqpnvpjdfyqhfzwvyrm4jcbflnkq2ufk5hrqxjhk5pqzq7xa";
// every member blob is noted only under a raw sha2-256 address (0084), as each of these is
const CID_P = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const blob = (cid: string, mime: string, size: number) => ({
  $type: "blob",
  ref: { $link: cid },
  mimeType: mime,
  size,
});
const profile = {
  $type: "com.opendatingprotocol.profile",
  images: [
    { image: blob(CID_A, "image/webp", 1000), alt: "First" },
    { image: blob(CID_B, "image/jpeg", 1000), alt: "Second" },
  ],
  videos: [
    {
      video: blob(CID_V, "video/mp4", 1000),
      poster: blob(CID_P, "image/webp", 1000),
      durationMs: 5000,
      alt: "Clip",
    },
  ],
};
const SENTENCE = "It looks like it shows explicit content, which Cherishly does not show.";
const ITEMS: [GateKind, string][] = [
  ["image", CID_A],
  ["image", CID_B],
  ["poster", CID_P],
  ["video", CID_V],
];
/**
 * What the gate answers: the cids named in `hidden` were kept off by the check; the video waits for
 * its own check unless `videoPassed`. The owner is told each state (0080).
 */
const gates = (hidden: string[], videoPassed = true): Gates =>
  new Map(
    ITEMS.map(([kind, cid]) => {
      const off = hidden.includes(cid);
      const waiting = kind === "video" && !videoPassed && !off;
      const state: MediaState = off ? "kept_off" : waiting ? "checking" : "shown";
      const gate: Gate = { visible: state === "shown", notShown: off ? SENTENCE : null, state };
      return [gateKey(kind, cid), gate] as const;
    }),
  );

Deno.test("pictureItems names every image and poster, never a video", () => {
  assertEquals(pictureItems(profile), [
    { cid: CID_A, kind: "image", position: 0 },
    { cid: CID_B, kind: "image", position: 1 },
    { cid: CID_P, kind: "poster", position: 0 },
  ]);
});

Deno.test(
  "others do not get a hidden picture, or a video whose poster is hidden, and keep the other indices",
  () => {
    const manifest = pictureManifest(profile, gates([CID_A, CID_P]), false, "Anna");
    assertEquals(manifest, { images: [{ index: 1, alt: "Picture 1 of Anna" }], videos: [] });
    assertEquals(mayServe(profile, gates([CID_A, CID_P]), "image", 0, false), false);
    assertEquals(mayServe(profile, gates([CID_A, CID_P]), "image", 1, false), true);
    assertEquals(mayServe(profile, gates([CID_A, CID_P]), "poster", 0, false), false);
    assertEquals(mayServe(profile, gates([CID_A, CID_P]), "video", 0, false), false);
  },
);

Deno.test("the owner keeps every picture and is told which is not shown, and each state", () => {
  const manifest = pictureManifest(profile, gates([CID_A, CID_P]), true);
  assertEquals(manifest.images, [
    { index: 0, alt: "First", notShown: SENTENCE, state: "kept_off" },
    { index: 1, alt: "Second", state: "shown" },
  ]);
  assertEquals(manifest.videos, [{ index: 0, alt: "Clip", notShown: SENTENCE, state: "kept_off" }]);
  assertEquals(mayServe(profile, gates([CID_A]), "image", 0, true), true);
});

Deno.test("others are never told a state", () => {
  const manifest = pictureManifest(profile, gates([CID_A]), false, "Anna");
  assertEquals(manifest, {
    images: [{ index: 1, alt: "Picture 1 of Anna" }],
    videos: [{ index: 0, alt: "Video 1 of Anna" }],
  });
});

Deno.test("others never read the description in the record, which nobody checked", () => {
  const told = {
    ...profile,
    images: profile.images.map((item) => ({ ...item, alt: "Write to me at anna@test.invalid" })),
    videos: profile.videos.map((item) => ({ ...item, alt: "My number is 0123" })),
  };
  assertEquals(pictureManifest(told, gates([]), false, "Anna and Ben"), {
    images: [
      { index: 0, alt: "Picture 1 of Anna and Ben" },
      { index: 1, alt: "Picture 2 of Anna and Ben" },
    ],
    videos: [{ index: 0, alt: "Video 1 of Anna and Ben" }],
  });
  // a name that could not be read leaves the text without one
  assertEquals(pictureManifest(told, gates([]), false, "").images[1], {
    index: 1,
    alt: "Picture 2",
  });
  // the owner reads their own words
  assertEquals(pictureManifest(told, gates([]), true, "").images[0]!.alt, told.images[0]!.alt);
});

Deno.test("mediaItems also asks about every video itself, under its own kind", () => {
  assertEquals(mediaItems(profile), [
    { cid: CID_A, kind: "image", position: 0 },
    { cid: CID_B, kind: "image", position: 1 },
    { cid: CID_P, kind: "poster", position: 0 },
    { cid: CID_V, kind: "video", position: 0 },
  ]);
});

Deno.test("a harmless poster never lets an unchecked video through to others", () => {
  const unchecked = gates([], false);
  assertEquals(pictureManifest(profile, unchecked, false, "Anna").videos, []);
  assertEquals(mayServe(profile, unchecked, "video", 0, false), false);
  assertEquals(mayServe(profile, unchecked, "poster", 0, false), false);
  // the pictures still show
  assertEquals(mayServe(profile, unchecked, "image", 0, false), true);
  assertEquals(pictureManifest(profile, unchecked, false, "Anna").images.length, 2);
});

Deno.test(
  "the owner sees a video being checked; a kept-off poster or video says why, and the video is off",
  () => {
    assertEquals(pictureManifest(profile, gates([], false), true).videos, [
      { index: 0, alt: "Clip", state: "checking" },
    ]);
    assertEquals(mayServe(profile, gates([], false), "video", 0, true), true);
    assertEquals(pictureManifest(profile, gates([CID_P], false), true).videos, [
      { index: 0, alt: "Clip", notShown: SENTENCE, state: "kept_off" },
    ]);
    assertEquals(pictureManifest(profile, gates([CID_V]), true).videos, [
      { index: 0, alt: "Clip", notShown: SENTENCE, state: "kept_off" },
    ]);
    assertEquals(mayServe(profile, gates([CID_V]), "video", 0, false), false);
  },
);

Deno.test("a video that passed with its poster is shown to others, and its owner told so", () => {
  assertEquals(pictureManifest(profile, gates([]), true).videos, [
    { index: 0, alt: "Clip", state: "shown" },
  ]);
  assertEquals(mayServe(profile, gates([]), "video", 0, false), true);
  assertEquals(mayServe(profile, gates([]), "poster", 0, false), true);
});

Deno.test("the gate's state is read only when it is one it knows", async () => {
  const rpc = (state: unknown) => ({
    rpc: (_name: string, a: Record<string, unknown>) =>
      Promise.resolve({
        data: (a.p_items as { cid: string }[]).map((item) => ({
          cid: item.cid,
          visible: true,
          not_shown: null,
          state,
        })),
        error: null,
      }),
  });
  const known = await gatePictures(rpc("checking"), "hh_x", pictureItems(profile), { owner: true });
  assertEquals(known?.get(gateKey("image", CID_A))?.state, "checking");
  const unknown = await gatePictures(rpc("approved"), "hh_x", pictureItems(profile), {
    owner: true,
  });
  assertEquals(unknown?.get(gateKey("image", CID_A))?.state, undefined);
  // no state at all (a gate before 0080, or Cherry Seed's): the owner's manifest carries none
  assertEquals(
    pictureManifest(profile, await gatePictures(rpc(null), "hh_x", mediaItems(profile)), true),
    {
      images: [
        { index: 0, alt: "First" },
        { index: 1, alt: "Second" },
      ],
      videos: [{ index: 0, alt: "Clip" }],
    },
  );
});

Deno.test("a video the gate passes, with its poster, reaches others (an example profile)", () => {
  assertEquals(pictureManifest(profile, gates([]), false, "Anna").videos, [
    { index: 0, alt: "Video 1 of Anna" },
  ]);
  assertEquals(mayServe(profile, gates([]), "video", 0, false), true);
});

Deno.test("an item the gate leaves out of its answer is hidden from others", () => {
  const partial: Gates = new Map([[gateKey("image", CID_A), { visible: true, notShown: null }]]);
  assertEquals(mayServe(profile, partial, "image", 0, false), true);
  assertEquals(mayServe(profile, partial, "image", 1, false), false);
  assertEquals(mayServe(profile, partial, "video", 0, false), false);
  assertEquals(mayServe(profile, partial, "image", 1, true), true);
});

Deno.test(
  "the same blob named as a picture and as a video gets two answers, one per kind",
  async () => {
    // the video slot names the cid of a picture that passed
    const reused = {
      ...profile,
      videos: [{ ...profile.videos[0], video: blob(CID_A, "video/mp4", 1000) }],
    };
    const rpc = {
      rpc: (_name: string, a: Record<string, unknown>) =>
        Promise.resolve({
          data: (a.p_items as { cid: string; kind: string }[]).map((item) => ({
            cid: item.cid,
            visible: item.kind !== "video",
            not_shown: null,
          })),
          error: null,
        }),
    };
    const result = await gatePictures(rpc, "hh_x", mediaItems(reused));
    assertEquals(mayServe(reused, result, "image", 0, false), true);
    assertEquals(mayServe(reused, result, "video", 0, false), false);
  },
);

Deno.test("an answer that does not match the items asked counts as no answer", async () => {
  const answer = (data: unknown) => ({ rpc: () => Promise.resolve({ data, error: null }) });
  const items = mediaItems(profile);
  assertEquals(await gatePictures(answer([]), "hh_x", items), null);
  assertEquals(
    await gatePictures(
      answer(
        items.map((item, i) => ({
          cid: i === 3 ? CID_A : item.cid,
          visible: true,
          not_shown: null,
        })),
      ),
      "hh_x",
      items,
    ),
    null,
  );
  assertEquals(await gatePictures(answer({ not: "a list" }), "hh_x", items), null);
});

Deno.test("a gate that cannot answer shows others nothing and the owner everything", async () => {
  const failing = { rpc: () => Promise.resolve({ data: null, error: { message: "down" } }) };
  const result = await gatePictures(failing, "hh_x", pictureItems(profile));
  assertEquals(result, null);
  assertEquals(mayServe(profile, result, "image", 0, false), false);
  assertEquals(mayServe(profile, result, "image", 0, true), true);
  assertEquals(pictureManifest(profile, result, false), { images: [], videos: [] });
  assertEquals(pictureManifest(profile, result, true).images.length, 2);
});

Deno.test("the gate is asked with ids and positions only", async () => {
  let args: Record<string, unknown> = {};
  const rpc = {
    rpc: (_name: string, a: Record<string, unknown>) => {
      args = a;
      return Promise.resolve({
        data: (a.p_items as { cid: string }[]).map((item) => ({
          cid: item.cid,
          visible: item.cid !== CID_A,
          not_shown: null,
        })),
        error: null,
      });
    },
  };
  const result = await gatePictures(rpc, "hh_x", pictureItems(profile), { owner: false });
  assertEquals(Object.keys(args).sort(), ["p_complete", "p_household_id", "p_items", "p_owner"]);
  assertEquals(result?.get(gateKey("image", CID_A))?.visible, false);
  assertEquals(result?.get(gateKey("image", CID_B))?.visible, true);
});

Deno.test("queuedMedia answers only the service role", async () => {
  const request = (headers: Record<string, string>) =>
    new Request("https://f.test/odp-bind", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ operation: "queuedMedia", householdId: "hh_x", cid: CID_A }),
    });
  assertEquals((await handle(request({}))).status, 401);
  assertEquals(
    (
      await handle(
        request({ authorization: "Bearer not-the-key", origin: "https://cherishly.love" }),
      )
    ).status,
    401,
  );
});

Deno.test("namedVideo finds a video and nothing else, never its poster", () => {
  assertEquals(namedVideo(profile, CID_V), { cid: CID_V, kind: "video", position: 0 });
  assertEquals(namedVideo(profile, CID_P), undefined);
  assertEquals(namedVideo(profile, CID_A), undefined);
  assertEquals(namedVideo(profile, "bafkreinotinthisrecord"), undefined);
});

Deno.test("queuedMedia asked for a video answers only the service role", async () => {
  const response = await handle(
    new Request("https://f.test/odp-bind", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer not-the-key" },
      body: JSON.stringify({
        operation: "queuedMedia",
        householdId: "hh_x",
        cid: CID_V,
        kind: "video",
      }),
    }),
  );
  assertEquals(response.status, 401);
});

Deno.test(
  "a blob whose address does not name its bytes is never noted, so it never waits in the queue",
  async () => {
    // both pass the record's CID shape, neither is a raw sha2-256 CIDv1 (blob-hash.ts)
    const DAG_PB = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
    const SHORT = "bafkreishortbutstillshapedlikeacid";
    const odd = {
      ...profile,
      images: [
        { image: blob(DAG_PB, "image/webp", 1000), alt: "Odd" },
        { image: blob(CID_B, "image/jpeg", 1000), alt: "Second" },
      ],
      videos: [{ ...profile.videos[0], video: blob(SHORT, "video/mp4", 1000) }],
    };
    const items = [
      { cid: CID_B, kind: "image", position: 1 },
      { cid: CID_P, kind: "poster", position: 0 },
    ];
    assertEquals(mediaItems(odd), items);
    assertEquals(pictureItems(odd), items);
    assertEquals(namedPicture(odd, DAG_PB), undefined);
    assertEquals(namedVideo(odd, SHORT), undefined);
    // the gate is asked (and so notes) only the blobs under a raw sha2-256 address
    let asked: unknown = null;
    const rpc = {
      rpc: (_name: string, a: Record<string, unknown>) => {
        asked = a.p_items;
        return Promise.resolve({
          data: (a.p_items as { cid: string }[]).map((item) => ({
            cid: item.cid,
            visible: true,
            not_shown: null,
          })),
          error: null,
        });
      },
    };
    const result = await gatePictures(rpc, "hh_x", mediaItems(odd), { complete: true });
    assertEquals(asked, items);
    // others are not offered what is never served; the rest shows as the gate says
    assertEquals(mayServe(odd, result, "image", 0, false), false);
    assertEquals(mayServe(odd, result, "image", 1, false), true);
    assertEquals(mayServe(odd, result, "video", 0, false), false);
    assertEquals(pictureManifest(odd, result, false, "Anna"), {
      images: [{ index: 1, alt: "Picture 1 of Anna" }],
      videos: [],
    });
  },
);

Deno.test("namedPicture finds an image or a poster and nothing else", () => {
  assertEquals(namedPicture(profile, CID_B), { cid: CID_B, kind: "image", position: 1 });
  assertEquals(namedPicture(profile, CID_P), { cid: CID_P, kind: "poster", position: 0 });
  assertEquals(namedPicture(profile, CID_V), undefined);
  assertEquals(namedPicture(profile, "bafkreinotinthisrecord"), undefined);
});
