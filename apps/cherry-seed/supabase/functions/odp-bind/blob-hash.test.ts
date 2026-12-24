import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { createHash } from "node:crypto";
import {
  BlobMismatch,
  exactly,
  memberAddress,
  rawSha256,
  verifiedBytes,
  verifiedResponse,
} from "./blob-hash.ts";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function base32(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());
/** The address an AT host gives these bytes: CIDv1, raw, sha2-256, base32. */
const cidOf = (bytes: Uint8Array, codec = 0x55) =>
  "b" + base32(new Uint8Array([0x01, codec, 0x12, 0x20, ...sha256(bytes)]));
const streamOf = (...chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
const drain = async (stream: ReadableStream<Uint8Array>) => {
  const out: number[] = [];
  for await (const chunk of stream) out.push(...chunk);
  return out;
};

const PICTURE = new TextEncoder().encode("the picture the check saw");
const OTHER = new TextEncoder().encode("another picture, same size");

Deno.test("an AT host's address names the SHA-256 of the bytes", () => {
  // the well-known address of no bytes at all
  assertEquals(
    cidOf(new Uint8Array()),
    "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
  );
  assertEquals(rawSha256(cidOf(PICTURE)), sha256(PICTURE));
  assertEquals(memberAddress(cidOf(PICTURE)), true);
});

Deno.test("an address in any other form names no digest, and is no member's address", () => {
  const forms = [
    cidOf(PICTURE, 0x70), // dag-pb ("bafybei...")
    "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG", // CIDv0
    cidOf(PICTURE).toUpperCase(),
    cidOf(PICTURE).slice(0, -1),
    cidOf(PICTURE) + "a",
    cidOf(PICTURE).slice(0, -1) + "z", // the last two bits must be zero
    "",
  ];
  for (const cid of forms) {
    assertEquals(rawSha256(cid), null, cid);
    assertEquals(memberAddress(cid), false, cid);
  }
});

Deno.test("exactly: the named bytes pass through, in the chunks they came in", async () => {
  const cid = cidOf(PICTURE);
  const out = await drain(
    exactly(streamOf(PICTURE.slice(0, 5), PICTURE.slice(5)), PICTURE.length, cid),
  );
  assertEquals(out, [...PICTURE]);
});

Deno.test("exactly: other bytes of the same size break the stream", async () => {
  const swapped = OTHER.slice(0, PICTURE.length);
  await assertRejects(
    () => drain(exactly(streamOf(swapped), PICTURE.length, cidOf(PICTURE))),
    BlobMismatch,
    "does not match its address",
  );
});

Deno.test("exactly: more or fewer bytes than declared break the stream", async () => {
  const cid = cidOf(PICTURE);
  await assertRejects(
    () => drain(exactly(streamOf(PICTURE, new Uint8Array(1)), PICTURE.length, cid)),
    BlobMismatch,
    "more media",
  );
  await assertRejects(
    () => drain(exactly(streamOf(PICTURE.slice(1)), PICTURE.length, cid)),
    BlobMismatch,
    "less media",
  );
});

Deno.test("exactly: a sample's address in another form is held to its size alone", async () => {
  const out = await drain(exactly(streamOf(OTHER), OTHER.length, cidOf(PICTURE, 0x70)));
  assertEquals(out.length, OTHER.length);
});

Deno.test("verifiedBytes: the whole blob, only when it is the one named", async () => {
  const cid = cidOf(PICTURE);
  assertEquals([...(await verifiedBytes(streamOf(PICTURE), PICTURE.length, cid))], [...PICTURE]);
  const swapped = OTHER.slice(0, PICTURE.length);
  await assertRejects(
    () => verifiedBytes(streamOf(swapped), PICTURE.length, cid),
    BlobMismatch,
    "does not match its address",
  );
  await assertRejects(
    () => verifiedBytes(streamOf(PICTURE, PICTURE), PICTURE.length, cid),
    BlobMismatch,
    "more media",
  );
  await assertRejects(
    () => verifiedBytes(streamOf(PICTURE.slice(2)), PICTURE.length, cid),
    BlobMismatch,
    "less media",
  );
});

/** A video-sized blob in chunks, and another of the same size that differs only in its last byte. */
const CHUNK = 64 * 1024;
const VIDEO = Uint8Array.from({ length: 3 * CHUNK }, (_, i) => (i * 7) % 251);
const SWAPPED = VIDEO.slice();
SWAPPED[SWAPPED.length - 1] ^= 0xff;
const chunksOf = (bytes: Uint8Array) =>
  [0, 1, 2].map((i) => bytes.slice(i * CHUNK, (i + 1) * CHUNK));

/** Serves one answer on a real local port and reads it the way the check does, chunk by chunk. */
async function throughServer(answer: () => Promise<Response>) {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, answer);
  try {
    const response = await fetch(`http://127.0.0.1:${server.addr.port}/`);
    let received = 0;
    let failed = false;
    try {
      for await (const chunk of response.body!) received += chunk.length;
    } catch {
      failed = true;
    }
    return { status: response.status, received, failed };
  } finally {
    await server.shutdown();
  }
}

Deno.test("exactly over HTTP: the named bytes arrive whole", async () => {
  const got = await throughServer(
    async () =>
      new Response(exactly(streamOf(...chunksOf(VIDEO)), VIDEO.length, cidOf(VIDEO)), {
        headers: { "content-length": String(VIDEO.length) },
      }),
  );
  assertEquals(got, { status: 200, received: VIDEO.length, failed: false });
});

Deno.test(
  "exactly over HTTP: other bytes end the answer short, and the client sees an error",
  async () => {
    const got = await throughServer(
      async () =>
        new Response(exactly(streamOf(...chunksOf(SWAPPED)), VIDEO.length, cidOf(VIDEO)), {
          headers: { "content-length": String(VIDEO.length) },
        }),
    );
    assertEquals(got.status, 200);
    assert(got.failed, "the client must see the answer break");
    assert(got.received <= VIDEO.length - CHUNK, `the last chunk must stay back (${got.received})`);
  },
);

Deno.test("verifiedResponse over HTTP: other bytes never leave, the named ones do", async () => {
  const answer = (bytes: Uint8Array) => async () =>
    (await verifiedResponse(streamOf(...chunksOf(bytes)), VIDEO.length, cidOf(VIDEO), {
      "content-type": "video/mp4",
    })) ?? new Response(null, { status: 404 });
  assertEquals(await throughServer(answer(SWAPPED)), { status: 404, received: 0, failed: false });
  assertEquals(await throughServer(answer(VIDEO)), {
    status: 200,
    received: VIDEO.length,
    failed: false,
  });
  // a short or long blob is no answer either
  const short = async () =>
    (await verifiedResponse(streamOf(VIDEO.slice(1)), VIDEO.length, cidOf(VIDEO), {})) ??
    new Response(null, { status: 404 });
  assertEquals((await throughServer(short)).status, 404);
});
