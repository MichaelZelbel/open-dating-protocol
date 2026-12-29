export const FORM_JSON_BYTES = 16 * 1024;
// Matches the assistant door's limit, with room for an inline image of up to 1 MB.
export const MANAGED_JSON_BYTES = 2 * 1024 * 1024;

type JsonObject = Record<string, unknown>;
type JsonBody = { value: JsonObject } | { error: string; status: 400 | 413 };

const tooLarge: JsonBody = { status: 413, error: "The request body is too large." };
const invalid: JsonBody = { status: 400, error: "Invalid request body." };

/** Far above what any function here takes; nobody who sends more needs an answer. */
const THROWN_AWAY = 64 * 1024 * 1024;

/**
 * Reads what is left of a request and keeps none of it. Whoever refuses a request before its end calls this
 * first: the gateway before these functions holds an answer back until it has passed the whole request on,
 * so a refusal given at once never arrives and the caller waits for nothing (measured 2026-12-28, 2.2 MB).
 */
export async function throwAway(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    for (let left = THROWN_AWAY; left > 0;) {
      const { done, value } = await reader.read();
      if (done) return;
      left -= value.byteLength;
    }
    await reader.cancel();
  } catch {
    // the sender is gone, and so is the one who would read the answer
  }
}

/** The same for a request nobody has begun to read. */
export async function throwAwayBody(request: Request): Promise<void> {
  if (request.body && !request.bodyUsed && !request.body.locked)
    await throwAway(request.body.getReader());
}

/** Buffers only a bounded JSON object. The streaming limit also covers missing or false lengths. */
export async function readJsonObject(
  request: Request,
  max = FORM_JSON_BYTES,
  allowEmpty = false,
): Promise<JsonBody> {
  if (Number(request.headers.get("content-length")) > max) {
    await throwAwayBody(request);
    return tooLarge;
  }
  if (!request.body) return allowEmpty ? { value: {} } : invalid;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await throwAway(reader);
        return tooLarge;
      }
      text += decoder.decode(value, { stream: true });
    }
    if (!bytes && allowEmpty) return { value: {} };
    const value: unknown = JSON.parse(text + decoder.decode());
    if (typeof value !== "object" || !value || Array.isArray(value)) return invalid;
    return { value: value as JsonObject };
  } catch {
    await throwAway(reader);
    return invalid;
  } finally {
    reader.releaseLock();
  }
}
