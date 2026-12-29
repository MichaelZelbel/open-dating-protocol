import { homeFetch, refuseWhenBusy } from "../_shared/home-fetch.ts";
import { PinnedBodyLengthError } from "../odp-managed/pinned-get.ts";
import { BlobMismatch, memberAddress, verifyBlobBytes } from "./blob-hash.ts";
import { MediaRefusal, NOT_A_SAMPLE, type DeclaredBlob } from "./sample-media.ts";
import { assertPublicDns, requestCheckedAddress, type CheckedNetwork } from "./security.ts";

const BLOB_TIMEOUT_MS = 15_000;

type BlobNetwork = CheckedNetwork & { fetch?: typeof fetch };
export type ProfileBlob = ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>;

function requireBlob(status: number): void {
  // A stale grant is retried by the public sample reader with a new one.
  if (status === 401 || status === 403)
    throw new Error(`Space media credential refused (${status})`);
  if (status < 200 || status >= 300 || status === 204 || status === 205)
    throw new MediaRefusal(404, NOT_A_SAMPLE);
}

/** Configured homes can stream; an external host's bytes must already match their address. */
export async function fetchProfileBlob(
  target: URL,
  blob: DeclaredBlob,
  headers: HeadersInit,
  configured: boolean,
  network: BlobNetwork = {},
): Promise<ProfileBlob> {
  if (configured) {
    await assertPublicDns(target.hostname, network.lookup);
    const response = await (network.fetch ?? homeFetch)(target.href, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(BLOB_TIMEOUT_MS),
    });
    try {
      requireBlob(response.status);
      if (!response.body) throw new MediaRefusal(404, NOT_A_SAMPLE);
      return response.body;
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
  }

  if (!memberAddress(blob.cid)) throw new MediaRefusal(404, NOT_A_SAMPLE);
  const response = await requestCheckedAddress(
    target,
    { headers, timeoutMs: BLOB_TIMEOUT_MS },
    network,
  );
  try {
    await refuseWhenBusy(response);
    requireBlob(response.status);
    return verifyBlobBytes(await response.body(blob.size), blob.size, blob.cid);
  } catch (error) {
    if (error instanceof PinnedBodyLengthError) throw new BlobMismatch(error.message);
    throw error;
  } finally {
    response.close();
  }
}
