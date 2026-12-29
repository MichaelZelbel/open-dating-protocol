import { assertEquals, assertRejects } from "jsr:@std/assert";
import { pinnedGet, type PinnedConnect } from "./pinned-get.ts";
import { readSource } from "./assistant-home.ts";
import { fetchCheckedJson } from "../odp-bind/security.ts";
import { fetchProfileBlob } from "../odp-bind/blob-fetch.ts";
import { BlobMismatch } from "../odp-bind/blob-hash.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const enc = (text: string) => new TextEncoder().encode(text);
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A stand-in TLS connection that answers with `answer`, cut into small pieces as a network would. */
function fakeHost(answer: Uint8Array, piece = 5) {
  const seen = { address: "", serverName: "", request: "", closed: false, connects: 0 };
  const connect: PinnedConnect = (address, serverName) => {
    seen.connects++;
    seen.address = address;
    seen.serverName = serverName;
    let at = 0;
    return Promise.resolve({
      readable: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (at >= answer.length) return controller.close();
          controller.enqueue(answer.slice(at, at + piece));
          at += piece;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          seen.request += new TextDecoder().decode(chunk);
        },
      }),
      close() {
        seen.closed = true;
      },
    });
  };
  return { connect, seen };
}

const ok = (headers: string, body: Uint8Array) =>
  join(enc(`HTTP/1.1 200 OK\r\n${headers}\r\n`), body);

const profileBlobUrl = new URL(
  "https://pds.example.com/xrpc/com.atproto.space.getBlob?repo=fixture",
);
const profileBlob = {
  cid: "bafkreicdkoq547qnzrhionioelk4t3u7hzyortu4gfjt5smrx3uiodcicq",
  mime: "image/png",
  size: PNG.length,
};
const publicProfileHost = (_name: string, type: "A" | "AAAA") =>
  Promise.resolve(type === "A" ? ["104.16.0.1"] : []);

Deno.test(
  "an external profile's media is checked before any of the pinned bytes are returned",
  async () => {
    const host = fakeHost(ok(`Content-Length: ${PNG.length}\r\n`, PNG));
    const result = await fetchProfileBlob(
      profileBlobUrl,
      profileBlob,
      { authorization: "Atproto-Space-Credential fixture" },
      false,
      { lookup: publicProfileHost, connect: host.connect },
    );
    assertEquals(result, PNG);
    assertEquals(host.seen.address, "104.16.0.1");
    assertEquals(host.seen.serverName, "pds.example.com");
    assertEquals(
      host.seen.request.includes("authorization: Atproto-Space-Credential fixture\r\n"),
      true,
    );
    assertEquals(host.seen.closed, true);
  },
);

Deno.test(
  "external media with a different CID or size is refused and its connection is closed",
  async () => {
    const different = new Uint8Array(PNG.length);
    for (const data of [different, PNG.slice(0, -1), join(PNG, enc("more"))]) {
      const host = fakeHost(ok(`Content-Length: ${data.length}\r\n`, data));
      await assertRejects(
        () =>
          fetchProfileBlob(profileBlobUrl, profileBlob, {}, false, {
            lookup: publicProfileHost,
            connect: host.connect,
          }),
        BlobMismatch,
      );
      assertEquals(host.seen.closed, true);
    }
  },
);

Deno.test(
  "configured samples keep the native stream, and an external credential refusal stays retryable",
  async () => {
    const sample = new Response(PNG);
    const oldCid = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    const stream = await fetchProfileBlob(
      profileBlobUrl,
      { ...profileBlob, cid: oldCid },
      {},
      true,
      {
        lookup: publicProfileHost,
        fetch: (_url, init) => {
          assertEquals(init?.redirect, "error");
          return Promise.resolve(sample);
        },
      },
    );
    assertEquals(stream === sample.body, true);
    await sample.body?.cancel();

    const host = fakeHost(enc("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"));
    await assertRejects(
      () =>
        fetchProfileBlob(profileBlobUrl, profileBlob, {}, false, {
          lookup: publicProfileHost,
          connect: host.connect,
        }),
      Error,
      "Space media credential refused (403)",
    );
    assertEquals(host.seen.closed, true);
  },
);

Deno.test(
  "external AT JSON posts use the checked address, original TLS name and exact byte length",
  async () => {
    const host = fakeHost(ok("Content-Type: application/json\r\nContent-Length: 2\r\n", enc("{}")));
    const reply = await fetchCheckedJson(
      new URL("https://pds.example.com/xrpc/an.operation"),
      { headers: { "content-type": "application/json" }, body: '{"name":"Léa"}' },
      {
        lookup: (_name, type) => Promise.resolve(type === "A" ? ["104.16.0.1"] : []),
        connect: host.connect,
      },
    );

    assertEquals(await reply.json(), {});
    assertEquals(host.seen.address, "104.16.0.1");
    assertEquals(host.seen.serverName, "pds.example.com");
    const [head, body] = host.seen.request.split("\r\n\r\n");
    assertEquals(
      head!.startsWith("POST /xrpc/an.operation HTTP/1.1\r\nHost: pds.example.com\r\n"),
      true,
    );
    assertEquals(head!.endsWith(`Content-Length: ${enc(body!).length}`), true);
    assertEquals(body, '{"name":"Léa"}');
    assertEquals(host.seen.closed, true);
  },
);

Deno.test("external AT JSON closes the connection if the response redirects", async () => {
  const host = fakeHost(enc("HTTP/1.1 302 Found\r\nLocation: https://next.example.com/\r\n\r\n"));
  await assertRejects(
    () =>
      fetchCheckedJson(
        new URL("https://pds.example.com/"),
        {},
        {
          lookup: (_name, type) => Promise.resolve(type === "A" ? ["104.16.0.1"] : []),
          connect: host.connect,
        },
      ),
    Error,
    "did not return a usable response",
  );
  assertEquals(host.seen.connects, 1);
  assertEquals(host.seen.closed, true);
});

Deno.test(
  "the GET goes to the checked address, with TLS for the name and the name as Host",
  async () => {
    const host = fakeHost(ok(`Content-Type: image/png\r\nContent-Length: ${PNG.length}\r\n`, PNG));
    const response = await pinnedGet(
      new URL("https://media.example.com/a/b.png?size=2"),
      "104.16.0.1",
      {
        connect: host.connect,
      },
    );
    assertEquals(response.status, 200);
    assertEquals(response.headers.get("content-type"), "image/png");
    assertEquals(await response.body(1024), PNG);
    response.close();
    assertEquals(host.seen.address, "104.16.0.1");
    assertEquals(host.seen.serverName, "media.example.com");
    assertEquals(host.seen.request.split("\r\n").slice(0, 2), [
      "GET /a/b.png?size=2 HTTP/1.1",
      "Host: media.example.com",
    ]);
    assertEquals(host.seen.request.includes("Connection: close\r\n"), true);
    assertEquals(host.seen.request.endsWith("\r\n\r\n"), true);
    assertEquals(host.seen.closed, true);
  },
);

Deno.test(
  "a chunked answer is put back together, and its size is counted against the limit",
  async () => {
    const chunked = join(
      enc("5\r\n"),
      PNG.slice(0, 5),
      enc("\r\n7;ext=1\r\n"),
      PNG.slice(5),
      enc("\r\n0\r\nX-Trailer: 1\r\n\r\n"),
    );
    const host = fakeHost(ok("Content-Type: image/png\r\nTransfer-Encoding: chunked\r\n", chunked));
    const response = await pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
      connect: host.connect,
    });
    assertEquals(await response.body(1024), PNG);
    response.close();
    const again = fakeHost(ok("Transfer-Encoding: chunked\r\n", chunked));
    const small = await pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
      connect: again.connect,
    });
    await assertRejects(() => small.body(8), Error, "too large");
    small.close();
  },
);

Deno.test("an answer without a length is read to its end, up to the limit", async () => {
  const host = fakeHost(ok("Content-Type: image/png\r\n", PNG));
  const response = await pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
    connect: host.connect,
  });
  assertEquals(await response.body(1024), PNG);
  const big = fakeHost(ok("Content-Type: image/png\r\n", new Uint8Array(2048)));
  const bigger = await pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
    connect: big.connect,
  });
  await assertRejects(() => bigger.body(1024), Error, "too large");
});

Deno.test(
  "a body of several megabytes in small pieces is read in time proportional to its size",
  async () => {
    // four megabytes in pieces of 64 bytes: 65,536 reads. Copying everything read so far on every
    // read (as this did before) would copy about 130 gigabytes here and never finish in time.
    const body = new Uint8Array(4 * 1024 * 1024);
    for (let i = 0; i < body.length; i += 4096) body[i] = (i / 4096) % 251;
    body[body.length - 1] = 7;
    // as one chunk of a chunked answer: hex size line, the bytes, the closing lines
    const chunkedBody = join(enc(`${body.length.toString(16)}\r\n`), body, enc("\r\n0\r\n\r\n"));
    // in 1,024 chunks of 4 KB each, so the chunk lines are read many times too
    const manyChunks = join(
      ...Array.from({ length: 1024 }, (_, i) => [
        enc("1000\r\n"),
        body.subarray(i * 4096, (i + 1) * 4096),
        enc("\r\n"),
      ]).flat(),
      enc("0\r\n\r\n"),
    );
    const started = performance.now();
    for (const [headers, answer] of [
      [`Content-Length: ${body.length}\r\n`, body],
      ["Transfer-Encoding: chunked\r\n", chunkedBody],
      ["Transfer-Encoding: chunked\r\n", manyChunks],
      ["", body],
    ] as const) {
      const host = fakeHost(ok(`Content-Type: image/png\r\n${headers}`, answer), 64);
      const response = await pinnedGet(new URL("https://media.example.com/big"), "104.16.0.1", {
        connect: host.connect,
        timeoutMs: 60_000,
      });
      const read = await response.body(8 * 1024 * 1024);
      response.close();
      assertEquals(read.length, body.length, headers);
      assertEquals(read, body, headers);
    }
    const took = performance.now() - started;
    assertEquals(took < 20_000, true, `took ${Math.round(took)} ms`);
  },
);

Deno.test(
  "endless headers, a cut answer and a host that never answers are all refused",
  async () => {
    const flood = fakeHost(enc(`HTTP/1.1 200 OK\r\nX: ${"a".repeat(64 * 1024)}`), 4096);
    await assertRejects(() =>
      pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", { connect: flood.connect }),
    );
    assertEquals(flood.seen.closed, true);
    const cut = fakeHost(enc("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc"));
    const response = await pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
      connect: cut.connect,
    });
    await assertRejects(() => response.body(1024), Error, "ended too early");
    const silent: PinnedConnect = () => new Promise(() => {});
    await assertRejects(
      () =>
        pinnedGet(new URL("https://media.example.com/x"), "104.16.0.1", {
          connect: silent,
          timeoutMs: 20,
        }),
      Error,
      "did not answer in time",
    );
    await assertRejects(() =>
      pinnedGet(new URL("https://media.example.com:8443/x"), "104.16.0.1", { connect: silent }),
    );
  },
);

const PUBLIC = async (_name: string, type: "A" | "AAAA") => (type === "A" ? ["104.16.0.1"] : []);

Deno.test("an assistant's media address is fetched from the address that was checked", async () => {
  const host = fakeHost(ok(`Content-Type: image/png\r\nContent-Length: ${PNG.length}\r\n`, PNG));
  const media = await readSource("https://media.example.com/me.png", ["image/png"], 1024, {
    lookup: PUBLIC,
    connect: host.connect,
  });
  assertEquals(media, { mime: "image/png", bytes: PNG });
  assertEquals(host.seen.address, "104.16.0.1");
  assertEquals(host.seen.serverName, "media.example.com");
});

Deno.test("a name that points anywhere private is never connected to", async () => {
  for (const answer of [
    ["10.0.0.5"],
    ["104.16.0.1", "127.0.0.1"],
    ["64:ff9b::a00:1"],
    ["2002:c0a8:101::1"],
  ]) {
    const host = fakeHost(ok("Content-Type: image/png\r\n", PNG));
    await assertRejects(() =>
      readSource("https://media.example.com/me.png", ["image/png"], 1024, {
        lookup: async (_name, type) =>
          answer.filter((ip) => ip.includes(":") === (type === "AAAA")),
        connect: host.connect,
      }),
    );
    assertEquals(host.seen.connects, 0, answer.join(","));
  }
});

Deno.test(
  "an address literal, a redirect, a wrong type and an oversized file are refused",
  async () => {
    for (const source of [
      "https://127.0.0.1/me.png",
      "https://0x7f.1/me.png",
      "https://[::1]/me.png",
    ]) {
      const host = fakeHost(ok("Content-Type: image/png\r\n", PNG));
      await assertRejects(
        () => readSource(source, ["image/png"], 1024, { lookup: PUBLIC, connect: host.connect }),
        Error,
        "Use a safe https media address.",
      );
      assertEquals(host.seen.connects, 0, source);
    }
    const redirect = fakeHost(
      enc("HTTP/1.1 302 Found\r\nLocation: https://10.0.0.5/\r\nContent-Length: 0\r\n\r\n"),
    );
    await assertRejects(
      () =>
        readSource("https://media.example.com/me.png", ["image/png"], 1024, {
          lookup: PUBLIC,
          connect: redirect.connect,
        }),
      Error,
      "could not be used",
    );
    assertEquals(redirect.seen.connects, 1);
    const wrongType = fakeHost(ok("Content-Type: text/html\r\n", PNG));
    await assertRejects(
      () =>
        readSource("https://media.example.com/me.png", ["image/png"], 1024, {
          lookup: PUBLIC,
          connect: wrongType.connect,
        }),
      Error,
      "could not be used",
    );
    const huge = fakeHost(ok("Content-Type: image/png\r\n", new Uint8Array(4096)));
    await assertRejects(
      () =>
        readSource("https://media.example.com/me.png", ["image/png"], 1024, {
          lookup: PUBLIC,
          connect: huge.connect,
        }),
      Error,
      "too large",
    );
    assertEquals(huge.seen.closed, true);
  },
);
