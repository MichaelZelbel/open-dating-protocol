// A request body over this size is refused before it is parsed: the assistant door is open to every
// account, and an unbounded body can exhaust the isolate's memory. 2 MB holds a 1 MB picture sent
// inline as a base64 data address (about 1.34 MB) with room, which is how the Telegram bot sends a
// member's photo. Videos and video covers over that size are https addresses only.
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Reads the body as text, or returns null when it is larger than `max` bytes. The content-length
 * header is checked first, and the body is also counted while it is read, because the header can be
 * missing or wrong.
 */
export async function readCappedText(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}
