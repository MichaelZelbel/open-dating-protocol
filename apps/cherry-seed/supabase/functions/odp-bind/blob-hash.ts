// A blob's address is the SHA-256 of its bytes. This server reads every member's picture and video
// from that member's own AT host, which the member may run: without checking the bytes against the
// address, a host could hand the picture check clean bytes and viewers other ones. So the bytes
// must match the address they were asked for, or they are not passed on.
//
// A raw sha2-256 CIDv1 ("bafkrei...", what an AT host makes of every uploaded blob) names the digest
// directly. A member's blob in any other form is refused (none was found among the live project's
// member media on 2026-12-09); a sample's is still passed on by its size alone, its host being
// Cherishly's own.
import { createHash } from "node:crypto";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** "b" (base32), then version 1, codec raw (0x55), sha2-256 (0x12), 32 bytes (0x20), the digest. */
const RAW_SHA256 = /^bafkrei[a-z2-7]{52}$/;

/** The digest a raw sha2-256 CIDv1 names, or null for a CID in any other form. */
export function rawSha256(cid: string): Uint8Array | null {
  if (!RAW_SHA256.test(cid)) return null;
  const bytes = new Uint8Array(36);
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of cid.slice(1)) {
    value = ((value << 5) | BASE32.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      if (at === bytes.length) return null;
      bytes[at++] = (value >> bits) & 0xff;
    }
  }
  // 58 characters carry 290 bits: the last two must be zero, or this is not the canonical form
  if (at !== bytes.length || (value & ((1 << bits) - 1)) !== 0) return null;
  if (bytes[0] !== 0x01 || bytes[1] !== 0x55 || bytes[2] !== 0x12 || bytes[3] !== 0x20) return null;
  return bytes.slice(4);
}

/** A member's blob is read only by an address that names its bytes. */
export const memberAddress = (cid: string) => rawSha256(cid) !== null;

/** The AT host sent other bytes than the address names, or another number of them. */
export class BlobMismatch extends Error {}

const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * The same bytes on their way out, counted against what the record declares and, for an address
 * that names its digest, hashed as they pass. The last chunk is held back until the count and the
 * digest match: on a mismatch the stream breaks with at least that chunk missing, so a response that
 * declared the blob's length ends short and every reader sees an error, never a complete answer.
 * Only a sample's view streams like this; a member's media goes out whole (verifiedResponse).
 */
export function exactly(
  body: ReadableStream<Uint8Array>,
  size: number,
  cid: string,
): ReadableStream<Uint8Array> {
  const digest = rawSha256(cid);
  const hash = digest ? createHash("sha256") : null;
  let seen = 0;
  let held: Uint8Array | null = null;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (chunk.length === 0) return;
        seen += chunk.length;
        if (seen > size) throw new BlobMismatch("AT host sent more media than its record declares");
        hash?.update(chunk);
        if (held) controller.enqueue(held);
        held = chunk;
      },
      flush(controller) {
        if (seen !== size)
          throw new BlobMismatch("AT host sent less media than its record declares");
        if (digest && hash && !same(new Uint8Array(hash.digest()), digest))
          throw new BlobMismatch("AT host sent media that does not match its address");
        if (held) controller.enqueue(held);
      },
    }),
  );
}

/**
 * The whole blob, read up to what the record declares and checked against its address before any
 * of it is passed on. Anything else is a BlobMismatch.
 */
export async function verifiedBytes(
  body: ReadableStream<Uint8Array>,
  size: number,
  cid: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader();
  const bytes = new Uint8Array(size);
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (read + value.length > size)
        throw new BlobMismatch("AT host sent more media than its record declares");
      bytes.set(value, read);
      read += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return verifyBlobBytes(bytes.subarray(0, read), size, cid);
}

/** Validates bytes already held in memory without copying them. */
export function verifyBlobBytes(
  bytes: Uint8Array<ArrayBuffer>,
  size: number,
  cid: string,
): Uint8Array<ArrayBuffer> {
  if (bytes.length < size)
    throw new BlobMismatch("AT host sent less media than its record declares");
  if (bytes.length > size)
    throw new BlobMismatch("AT host sent more media than its record declares");
  const digest = rawSha256(cid);
  if (digest && !same(new Uint8Array(createHash("sha256").update(bytes).digest()), digest))
    throw new BlobMismatch("AT host sent media that does not match its address");
  return bytes;
}

/** Serves bytes that have already passed the blob's size and CID check. */
export function checkedBlobResponse(
  bytes: Uint8Array<ArrayBuffer>,
  headers: Record<string, string>,
): Response {
  return new Response(bytes, {
    status: 200,
    headers: { ...headers, "content-length": String(bytes.length) },
  });
}

/**
 * A 200 answer with the whole blob, checked against its address before its first byte is sent, or
 * null when the AT host sent other bytes (or another number of them) than the address names.
 */
export async function verifiedResponse(
  body: ReadableStream<Uint8Array>,
  size: number,
  cid: string,
  headers: Record<string, string>,
): Promise<Response | null> {
  try {
    const bytes = await verifiedBytes(body, size, cid);
    return checkedBlobResponse(bytes, headers);
  } catch (error) {
    if (error instanceof BlobMismatch) return null;
    throw error;
  }
}
