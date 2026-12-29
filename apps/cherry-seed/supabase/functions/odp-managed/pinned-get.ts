// One HTTPS request to an address that was checked first.
//
// Why not fetch: the address check (publicAddress in odp-bind/security.ts) asks DNS where the name
// points, and fetch would then ask again. A name that answers "public" to the check and "private"
// a moment later (DNS rebinding) would get fetch onto Supabase's own network. Deno's fetch has no
// way to be told which address to use, and Deno.connectTls checks the certificate against the
// address it connects to, so it cannot connect to an IP and still check the name. So this opens the
// TCP connection itself to the checked address (Deno.connect), then starts TLS on it with the
// original name (Deno.startTls: SNI and the certificate check use that name), and speaks plain
// HTTP/1.1 over it. Supabase's Edge Runtime has Deno.connect and Deno.startTls (its
// ext/runtime/js/denoOverrides.js), and only ports 25 and 587 are closed to it.
//
// A redirect is never followed. The answer's headers are capped and its body is read only up to
// the caller's maximum.

export type PinnedConnection = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void;
};
/** Opens a TLS connection to `address` port 443, checking the certificate for `serverName`. */
export type PinnedConnect = (address: string, serverName: string) => Promise<PinnedConnection>;

export const connectPinned: PinnedConnect = async (address, serverName) => {
  const tcp = await Deno.connect({ hostname: address.replace(/^\[|\]$/g, ""), port: 443 });
  try {
    return await Deno.startTls(tcp, { hostname: serverName, alpnProtocols: ["http/1.1"] });
  } catch (error) {
    try {
      tcp.close();
    } catch {
      // already closed by the failed handshake
    }
    throw error;
  }
};

const MAX_HEADER_BYTES = 32 * 1024;
const MAX_LINE_BYTES = 1024;
const CRLF = new Uint8Array([13, 10]);
const HEADER_END = new Uint8Array([13, 10, 13, 10]);

export class PinnedGetError extends Error {}
export class PinnedBodyLengthError extends PinnedGetError {}

export type PinnedResponse = {
  status: number;
  headers: Headers;
  /** The body, refused once it passes `maximum` bytes. */
  body(maximum: number): Promise<Uint8Array<ArrayBuffer>>;
  close(): void;
};

type PinnedOptions = { connect?: PinnedConnect; timeoutMs?: number };
type PinnedRequestOptions = PinnedOptions & { headers?: HeadersInit; body?: string };

function indexOf(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  for (let i = from; i <= haystack.length - needle.length; i++) {
    let j = 0;
    while (j < needle.length && haystack[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

const EMPTY = new Uint8Array(0);

/** The first `count` bytes of `parts`, copied once into one array. */
function firstBytes(parts: Uint8Array[], count: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(count);
  let offset = 0;
  for (const part of parts) {
    if (offset >= count) break;
    const piece = part.length <= count - offset ? part : part.subarray(0, count - offset);
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

/** The last `count` bytes of `parts` (count at most their size). */
function lastBytes(parts: Uint8Array[], count: number): Uint8Array {
  const out = new Uint8Array(count);
  let end = count;
  for (let i = parts.length - 1; i >= 0 && end > 0; i--) {
    const part = parts[i]!;
    const piece = part.length <= end ? part : part.subarray(part.length - end);
    out.set(piece, end - piece.length);
    end -= piece.length;
  }
  return out;
}

// Every byte is copied a bounded number of times: pieces are kept as the stream hands them over
// and copied once into the answer, so a large body read in many small pieces costs what its size does.
class Reader {
  /** Bytes read from the stream and not used yet (the rest of the last piece). */
  private pending: Uint8Array = EMPTY;
  constructor(private readonly source: ReadableStreamDefaultReader<Uint8Array>) {}

  /** What is pending, else the stream's next piece; null at the end of the stream. */
  private async next(): Promise<Uint8Array | null> {
    if (this.pending.length) {
      const piece = this.pending;
      this.pending = EMPTY;
      return piece;
    }
    for (;;) {
      const { done, value } = await this.source.read();
      if (done) return null;
      if (value.length) return value;
    }
  }

  /** Everything up to `marker` (which is consumed too), at most `limit` bytes before it. */
  async until(marker: Uint8Array, limit: number): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let size = 0;
    const most = limit + marker.length;
    for (;;) {
      const piece = await this.next();
      if (!piece) throw new PinnedGetError("The answer ended too early");
      // the piece is searched with the bytes just before it, for a marker split between two pieces,
      // and never further than the limit allows
      const carry = Math.min(size, marker.length - 1);
      const reach = Math.min(piece.length, most - size);
      const window = carry
        ? firstBytes([lastBytes(parts, carry), piece], carry + reach)
        : piece.subarray(0, reach);
      const found = indexOf(window, marker);
      if (found >= 0) {
        const at = size - carry + found;
        if (at > limit) throw new PinnedGetError("The answer's headers are too long");
        this.pending = piece.subarray(at + marker.length - size);
        return firstBytes(at > size ? [...parts, piece] : parts, at);
      }
      parts.push(piece);
      size += piece.length;
      if (size > most) throw new PinnedGetError("The answer's headers are too long");
    }
  }

  /** Exactly `length` bytes, into one array made for them. */
  async exactly(length: number): Promise<Uint8Array<ArrayBuffer>> {
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const piece = await this.next();
      if (!piece) throw new PinnedBodyLengthError("The answer ended too early");
      const count = Math.min(piece.length, length - filled);
      out.set(count === piece.length ? piece : piece.subarray(0, count), filled);
      filled += count;
      if (count < piece.length) this.pending = piece.subarray(count);
    }
    return out;
  }

  /** The rest of the stream, refused once it passes `maximum` bytes. */
  async rest(maximum: number): Promise<Uint8Array<ArrayBuffer>> {
    const parts: Uint8Array[] = [];
    let size = 0;
    for (let piece = await this.next(); piece; piece = await this.next()) {
      size += piece.length;
      if (size > maximum) throw new PinnedBodyLengthError("too large");
      parts.push(piece);
    }
    return firstBytes(parts, size);
  }
}

async function chunked(reader: Reader, maximum: number): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const line = new TextDecoder().decode(await reader.until(CRLF, MAX_LINE_BYTES));
    const length = /^([0-9a-fA-F]{1,8})(?:;.*)?$/.exec(line.trim())?.[1];
    if (length === undefined) throw new PinnedGetError("The answer's chunks are malformed");
    const count = parseInt(length, 16);
    if (count === 0) {
      // trailers, up to the empty line
      for (;;)
        if ((await reader.until(CRLF, MAX_LINE_BYTES)).length === 0) return firstBytes(parts, size);
    }
    size += count;
    if (size > maximum) throw new PinnedBodyLengthError("too large");
    parts.push(await reader.exactly(count));
    if ((await reader.until(CRLF, 2)).length !== 0)
      throw new PinnedGetError("The answer's chunks are malformed");
  }
}

/** Makes a GET or JSON POST to a checked address, with the original host's TLS identity. */
export async function pinnedRequest(
  url: URL,
  address: string,
  {
    connect = connectPinned,
    timeoutMs = 10_000,
    headers: inputHeaders,
    body,
  }: PinnedRequestOptions = {},
): Promise<PinnedResponse> {
  if (url.protocol !== "https:" || (url.port && url.port !== "443") || url.username || url.password)
    throw new PinnedGetError("Only https on port 443");
  let connection: PinnedConnection | null = null;
  let timedOut = false;
  let giveUp: (error: Error) => void = () => {};
  const deadline = new Promise<never>((_, reject) => (giveUp = reject));
  deadline.catch(() => {});
  const timer = setTimeout(() => {
    timedOut = true;
    giveUp(new PinnedGetError("The media host did not answer in time"));
    try {
      connection?.close();
    } catch {
      // already closed
    }
  }, timeoutMs);
  const close = () => {
    clearTimeout(timer);
    try {
      connection?.close();
    } catch {
      // already closed
    }
  };
  try {
    const opened = connect(address, url.hostname);
    // a connection that arrives after the deadline is closed at once
    opened.then((late) => timedOut && late.close()).catch(() => {});
    connection = await Promise.race([opened, deadline]);
    const target = `${url.pathname || "/"}${url.search}`;
    const encoder = new TextEncoder();
    const payload = body === undefined ? null : encoder.encode(body);
    const fields = new Headers(inputHeaders);
    for (const name of [
      "host",
      "user-agent",
      "accept-encoding",
      "connection",
      "transfer-encoding",
      "content-length",
    ])
      fields.delete(name);
    if (!fields.has("accept")) fields.set("accept", "*/*");
    const additional = [...fields].map(([name, value]) => `${name}: ${value}\r\n`).join("");
    const length = payload ? `Content-Length: ${payload.length}\r\n` : "";
    const userAgent = inputHeaders ? "Cherishly-checked-fetch" : "Cherishly-media-fetch";
    const request =
      `${payload ? "POST" : "GET"} ${target} HTTP/1.1\r\nHost: ${url.host}\r\n` +
      `User-Agent: ${userAgent}\r\nAccept-Encoding: identity\r\nConnection: close\r\n` +
      `${additional}${length}\r\n`;
    const writer = connection.writable.getWriter();
    await writer.write(encoder.encode(request));
    if (payload) await writer.write(payload);
    writer.releaseLock();
    const reader = new Reader(connection.readable.getReader());
    const head = new TextDecoder().decode(await reader.until(HEADER_END, MAX_HEADER_BYTES));
    const [statusLine, ...lines] = head.split("\r\n");
    const status = Number(/^HTTP\/1\.[01] (\d{3})(?: .*)?$/.exec(statusLine ?? "")?.[1]);
    if (!Number.isInteger(status))
      throw new PinnedGetError("The media host did not answer in HTTP/1.1");
    const headers = new Headers();
    for (const line of lines) {
      const colon = line.indexOf(":");
      if (colon <= 0) throw new PinnedGetError("The answer's headers are malformed");
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
    return {
      status,
      headers,
      close,
      async body(maximum: number) {
        const encoding = headers.get("transfer-encoding")?.toLowerCase();
        if (encoding && encoding !== "chunked")
          throw new PinnedGetError("Unknown transfer encoding");
        if (encoding === "chunked") return await chunked(reader, maximum);
        const declared = headers.get("content-length");
        if (declared !== null) {
          if (!/^\d{1,12}$/.test(declared))
            throw new PinnedGetError("The answer's length is malformed");
          const length = Number(declared);
          if (length > maximum) throw new PinnedBodyLengthError("too large");
          return await reader.exactly(length);
        }
        return await reader.rest(maximum);
      },
    };
  } catch (error) {
    close();
    throw timedOut ? new PinnedGetError("The media host did not answer in time") : error;
  }
}

/** A bounded GET for the assistant's media input. */
export function pinnedGet(
  url: URL,
  address: string,
  options?: PinnedOptions,
): Promise<PinnedResponse> {
  return pinnedRequest(url, address, options);
}
