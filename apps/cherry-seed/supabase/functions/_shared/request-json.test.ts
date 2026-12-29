import { assertEquals } from "jsr:@std/assert@1.0.14";
import { readJsonObject } from "./request-json.ts";

const encoder = new TextEncoder();
const post = (body?: BodyInit, headers?: HeadersInit) =>
  new Request("https://example.test/", { method: "POST", body, headers });

Deno.test("accepts a JSON object at the exact byte limit across streamed chunks", async () => {
  const data = encoder.encode('{"name":"Léa"}');
  const split = data.indexOf(0xc3) + 1;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data.subarray(0, split));
      controller.enqueue(data.subarray(split));
      controller.close();
    },
  });
  assertEquals(await readJsonObject(post(body), data.length), { value: { name: "Léa" } });
});

Deno.test("enforces declared and streamed limits", async () => {
  const expected = { status: 413, error: "The request body is too large." } as const;
  assertEquals(await readJsonObject(post("{}", { "content-length": "12" }), 10), expected);
  assertEquals(await readJsonObject(post('{"x":123}', { "content-length": "4" }), 8), expected);
  assertEquals(await readJsonObject(post('{"x":123}'), 8), expected);
});

Deno.test(
  "a refusal comes after the whole request, or the gateway would never hand it on",
  async () => {
    const parts = ['{"x":"', "\xff".repeat(20), "y".repeat(20), '"}'];
    for (const [max, first, headers] of [
      [10, encoder.encode(parts[0]), {}],
      [10, encoder.encode(parts[0]), { "content-length": "48" }],
      // not text: refused at the first piece
      [1000, new Uint8Array([0xff, 0xff]), {}],
    ] as const) {
      let ended = false;
      const pieces = [first, ...parts.slice(1).map((part) => encoder.encode(part))];
      const body = new ReadableStream<Uint8Array>({
        pull(to) {
          const piece = pieces.shift();
          if (piece) return to.enqueue(piece);
          ended = true;
          to.close();
        },
      });
      assertEquals("error" in (await readJsonObject(post(body, headers), max)), true);
      assertEquals(ended, true);
    }
  },
);

Deno.test("accepts only objects, with empty bodies allowed explicitly", async () => {
  const expected = { status: 400, error: "Invalid request body." } as const;
  for (const body of [undefined, "", "null", "[]", "false", "42", '"text"', "{"]) {
    assertEquals(await readJsonObject(post(body)), expected);
  }
  assertEquals(await readJsonObject(post(undefined), undefined, true), { value: {} });
  assertEquals(await readJsonObject(post(""), undefined, true), { value: {} });
  assertEquals(await readJsonObject(post("null"), undefined, true), expected);
});
