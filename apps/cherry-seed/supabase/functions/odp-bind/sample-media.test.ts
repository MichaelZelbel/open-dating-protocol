import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  allowSampleRead, buildManifest, MediaRefusal, NOT_A_SAMPLE, pickSampleBlob, readMediaPath,
  readRange, sampleMediaRows, type HouseholdRow, type LinkRow, type MediaRow, type SampleRow,
} from "./sample-media.ts";

const CID = "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq";
const OTHER_CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const VIDEO_CID = "bafkreif7cvbqpnvpjdfyqhfzwvyrm4jcbflnkq2ufk5hrqxjhk5pqzq7xa";
const SAMPLE_03 = "did:web:demo-03.pds.opendatingprotocol.com";
const REAL_PERSON = "did:plc:d3dxmnets3bsqzyrkuja6alw";

const blob = (cid: string, mime: string, size: number) => ({
  $type: "blob", ref: { $link: cid }, mimeType: mime, size,
});

function profile(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    $type: "com.opendatingprotocol.profile",
    kind: "single",
    displayName: "Fictional sample 03",
    people: [{ memberKey: "c-0001", name: "Sam" }],
    images: [
      { image: blob(CID, "image/webp", 64_000), kind: "photo", alt: "Sam on a balcony" },
      { image: blob(OTHER_CID, "image/jpeg", 120_000), kind: "avatar", alt: "Sam's avatar" },
    ],
    videos: [
      { video: blob(VIDEO_CID, "video/mp4", 2_400_000), poster: blob(CID, "image/webp", 64_000),
        durationMs: 8200, alt: "Sam saying hello" },
    ],
    ...extra,
  };
}

const refusal = (run: () => unknown, status = 404): MediaRefusal => {
  const error = assertThrows(run, MediaRefusal) as MediaRefusal;
  assertEquals(error.status, status);
  return error;
};

Deno.test("a request may name an ordinal and an index, and nothing else at all", () => {
  assertEquals(readMediaPath("/functions/v1/odp-bind/sample-media"), { manifest: true });
  assertEquals(readMediaPath("/functions/v1/odp-bind/sample-media/3/image/0"),
    { ordinal: 3, kind: "image", index: 0 });
  assertEquals(readMediaPath("/odp-bind/sample-media/10/video/2"),
    { ordinal: 10, kind: "video", index: 2 });
  assertEquals(readMediaPath("/odp-bind/sample-media/1/poster/0"),
    { ordinal: 1, kind: "poster", index: 0 });

  // No DID, CID, URL or host can be expressed in the path, so none can be asked for.
  assertEquals(readMediaPath(`/odp-bind/sample-media/${SAMPLE_03}/image/0`), null);
  assertEquals(readMediaPath(`/odp-bind/sample-media/${REAL_PERSON}/image/0`), null);
  assertEquals(readMediaPath(`/odp-bind/sample-media/3/image/${CID}`), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/blob/https://evil.example/x.png"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/../../secrets"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/image/0/extra"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/image"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/captions/0"), null);
  assertEquals(readMediaPath("/odp-bind"), null);
  assertEquals(readMediaPath("/functions/v1/odp-bind/other-media/3/image/0"), null);

  // Only the ten ordinals, and only an index the Lexicon allows.
  assertEquals(readMediaPath("/odp-bind/sample-media/0/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/11/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/03/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3.0/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/-1/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/1e1/image/0"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/image/12"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/video/3"), null);
  assertEquals(readMediaPath("/odp-bind/sample-media/3/image/11"),
    { ordinal: 3, kind: "image", index: 11 });
});

Deno.test("only the exact allowlisted sample may be read, and every refusal reads the same", () => {
  const source: SampleRow = { ordinal: 3, household_id: "hh_odp_sample_03", did: SAMPLE_03 };
  const link: LinkRow = { did: SAMPLE_03, active: true };
  const household: HouseholdRow = { example: true };
  assertEquals(allowSampleRead(3, source, link, household),
    { did: SAMPLE_03, householdId: "hh_odp_sample_03" });

  // Not on the allowlist at all: no row, so no media.
  assertEquals(refusal(() => allowSampleRead(3, null, link, household)).message, NOT_A_SAMPLE);
  assertEquals(refusal(() => allowSampleRead(4, source, link, household)).message, NOT_A_SAMPLE);
  // A real person's account, however it got into the row: the ordinal is bound to its own DID.
  refusal(() => allowSampleRead(3, { ...source, did: REAL_PERSON }, { did: REAL_PERSON, active: true }, household));
  // The row is right but the link points at someone else, or stopped reading, or was purged.
  refusal(() => allowSampleRead(3, source, { did: REAL_PERSON, active: true }, household));
  refusal(() => allowSampleRead(3, source, { did: SAMPLE_03, active: false }, household));
  refusal(() => allowSampleRead(3, source, null, household));
  // The profile no longer says it is made up: it is not shown as a sample and not read as one.
  refusal(() => allowSampleRead(3, source, link, { example: false }));
  refusal(() => allowSampleRead(3, source, link, null));
});

Deno.test("the blob served is the one the owner-held record declares at that index", () => {
  assertEquals(pickSampleBlob(profile(), "image", 0), {
    blob: { cid: CID, mime: "image/webp", size: 64_000 },
    alt: "Sam on a balcony", kind: "photo",
  });
  assertEquals(pickSampleBlob(profile(), "image", 1).kind, "avatar");
  assertEquals(pickSampleBlob(profile(), "video", 0).blob,
    { cid: VIDEO_CID, mime: "video/mp4", size: 2_400_000 });
  assertEquals(pickSampleBlob(profile(), "poster", 0).blob,
    { cid: CID, mime: "image/webp", size: 64_000 });

  // Past what the record declares there is nothing, so there is nothing to serve.
  refusal(() => pickSampleBlob(profile(), "image", 2));
  refusal(() => pickSampleBlob(profile(), "video", 1));
  refusal(() => pickSampleBlob(profile({ images: undefined, videos: undefined }), "image", 0));
  refusal(() => pickSampleBlob({ ...profile(), $type: "app.bsky.actor.profile" }, "image", 0));
});

Deno.test("a record that breaks its own bounds is refused rather than read loosely", () => {
  const image = (mime: string, size: number, cid = CID) => profile({
    images: [{ image: blob(cid, mime, size) }],
  });
  // A video dressed as a picture, and a picture dressed as a video.
  refusal(() => pickSampleBlob(image("video/mp4", 64_000), "image", 0));
  refusal(() => pickSampleBlob(image("text/html", 64_000), "image", 0));
  refusal(() => pickSampleBlob(image("image/svg+xml", 64_000), "image", 0));
  refusal(() => pickSampleBlob(profile({
    videos: [{ video: blob(VIDEO_CID, "image/png", 100), poster: blob(CID, "image/webp", 100), durationMs: 1000 }],
  }), "video", 0));
  // Bigger than the Lexicon allows, empty, or not a number at all.
  refusal(() => pickSampleBlob(image("image/webp", 1024 * 1024 + 1), "image", 0));
  refusal(() => pickSampleBlob(image("image/webp", 0), "image", 0));
  refusal(() => pickSampleBlob(image("image/webp", 1.5), "image", 0));
  refusal(() => pickSampleBlob(profile({
    videos: [{ video: blob(VIDEO_CID, "video/mp4", 16 * 1024 * 1024 + 1), poster: blob(CID, "image/webp", 100), durationMs: 1000 }],
  }), "video", 0));
  // Something that is not a content address: a path, a URL, a host, nothing.
  refusal(() => pickSampleBlob(image("image/webp", 100, "../../etc/passwd"), "image", 0));
  refusal(() => pickSampleBlob(image("image/webp", 100, "https://evil.example/x.png"), "image", 0));
  refusal(() => pickSampleBlob(image("image/webp", 100, ""), "image", 0));
  refusal(() => pickSampleBlob(profile({ images: [{ image: { ref: {} } }] }), "image", 0));
  // Longer than the Lexicon's own maximum: the list is not read at all.
  refusal(() => pickSampleBlob(profile({
    images: Array.from({ length: 13 }, () => ({ image: blob(CID, "image/webp", 100) })),
  }), "image", 0));
  refusal(() => pickSampleBlob(profile({ images: "a picture, honestly" }), "image", 0));
  // A video longer than a short video, or with no length at all.
  refusal(() => pickSampleBlob(profile({
    videos: [{ video: blob(VIDEO_CID, "video/mp4", 100), poster: blob(CID, "image/webp", 100), durationMs: 30001 }],
  }), "video", 0));
  refusal(() => pickSampleBlob(profile({
    videos: [{ video: blob(VIDEO_CID, "video/mp4", 100), poster: blob(CID, "image/webp", 100) }],
  }), "video", 0));
});

Deno.test("the index Cherishly keeps says what the record has, and leaves out what it cannot read", () => {
  assertEquals(sampleMediaRows(profile()), [
    { kind: "image", position: 0, picture_kind: "photo", alt: "Sam on a balcony", duration_ms: null },
    { kind: "image", position: 1, picture_kind: "avatar", alt: "Sam's avatar", duration_ms: null },
    { kind: "video", position: 0, picture_kind: "photo", alt: "Sam saying hello", duration_ms: 8200 },
  ]);
  // Sample 10 keeps no picture on purpose: the index is empty and the screen stays blank.
  assertEquals(sampleMediaRows(profile({ images: undefined, videos: undefined })), []);
  assertEquals(sampleMediaRows({ $type: "app.bsky.actor.profile" }), []);
  // One unreadable picture is left out and the next one keeps the index it is really at, so the
  // address a visitor is given still points at the picture the record declares there.
  assertEquals(sampleMediaRows(profile({
    images: [
      { image: blob(CID, "application/zip", 100) },
      { image: blob(OTHER_CID, "image/png", 100), alt: "The readable one" },
    ],
    videos: [{ video: blob(VIDEO_CID, "video/mp4", 100), poster: blob(CID, "text/vtt", 10), durationMs: 500 }],
  })), [
    { kind: "image", position: 1, picture_kind: "photo", alt: "The readable one", duration_ms: null },
  ]);
});

Deno.test("the public manifest holds only the live samples, in the operator's order", () => {
  const sources: SampleRow[] = [3, 1, 2].map((ordinal) => ({
    ordinal,
    household_id: `hh_odp_sample_0${ordinal}`,
    did: `did:web:demo-0${ordinal}.pds.opendatingprotocol.com`,
  }));
  const links = new Map<string, LinkRow>(sources.map((source) =>
    [source.household_id, { did: source.did, active: source.ordinal !== 2 }]));
  const households = new Map<string, HouseholdRow>(sources.map((source) =>
    [source.household_id, { example: source.ordinal !== 3 }]));
  const rows: MediaRow[] = [
    { kind: "image", position: 0, picture_kind: "avatar", alt: "One", duration_ms: null },
    { kind: "video", position: 0, picture_kind: "photo", alt: "Two", duration_ms: 4000 },
  ];
  const media = new Map<string, MediaRow[]>([
    ["hh_odp_sample_01", rows],
    // A sample whose source stopped reading, and one that lost its made-up mark: both gone from
    // the manifest, so nothing tells a visitor to ask for their pictures.
    ["hh_odp_sample_02", rows],
    ["hh_odp_sample_03", rows],
  ]);
  assertEquals(buildManifest(sources, links, households, media), {
    samples: [{
      ordinal: 1,
      householdId: "hh_odp_sample_01",
      images: [{ index: 0, kind: "avatar", alt: "One" }],
      videos: [{ index: 0, alt: "Two", durationMs: 4000 }],
    }],
  });
  // A live sample with no media of its own is still in the manifest, with an empty gallery.
  assertEquals(buildManifest([sources[1]!], links, households, new Map()).samples,
    [{ ordinal: 1, householdId: "hh_odp_sample_01", images: [], videos: [] }]);
  assertEquals(buildManifest([], new Map(), new Map(), new Map()), { samples: [] });
});

Deno.test("a browser's byte range is answered exactly or refused", () => {
  assertEquals(readRange(null, 1000), null);
  assertEquals(readRange("", 1000), null);
  assertEquals(readRange("bytes=0-", 1000), { start: 0, end: 999 });
  assertEquals(readRange("bytes=100-199", 1000), { start: 100, end: 199 });
  // A player may ask past the end of a short video; it gets what is there.
  assertEquals(readRange("bytes=900-5000", 1000), { start: 900, end: 999 });
  assertEquals(readRange("bytes=-200", 1000), { start: 800, end: 999 });
  refusal(() => readRange("bytes=1000-1200", 1000), 416);
  refusal(() => readRange("bytes=200-100", 1000), 416);
  refusal(() => readRange("bytes=-0", 1000), 416);
  refusal(() => readRange("bytes=0-10, 20-30", 1000), 416);
  refusal(() => readRange("items=0-10", 1000), 416);
  refusal(() => readRange("bytes=-", 1000), 416);
});
