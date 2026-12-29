// @vitest-environment node
// The app's own code for a profile, its pictures and its chats, against the server's real list of what a
// browser may do in an account Cherishly keeps (odp-managed/account-call.ts) and a home in memory. A call
// the app makes and the list does not know fails here, and so does a token that reaches the browser.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Household, Listing } from "@/protocol/types";
import { readAllChats } from "../../../supabase/functions/_shared/chat-reading";
import { homeCall } from "./account-space";

type Value = Record<string, unknown>;
type Server = {
  newHandle: (content: Value) => Promise<{ handle: string; expiresIn: number }>;
  answerAccountCall: (
    request: Request,
    clients: () => unknown,
    cors: Record<string, string>,
  ) => Promise<Response>;
};
const USER = "00000000-0000-4000-8000-000000000001";
const DID = `did:plc:${"a".repeat(24)}`;
const TOKEN = "the-token-of-the-account";
const PDS = "https://pds.opendatingprotocol.com";
const BACKEND = "https://backend.example";
const PROFILE = "com.opendatingprotocol.profile";
const OWN = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;
const CHATS = `at:space/${DID}/com.opendatingprotocol.chatSpace/chats`;

let server: Server;
/** record key by `<space>/<collection>/<rkey>`, files by their id */
let records: Map<string, Value>;
let files: Map<string, Blob>;
/** what the browser saw of every answer, and where it asked */
let seen: string[];
let asked: string[];

vi.mock("@atproto/oauth-client-browser", () => ({ BrowserOAuthClient: {} }));
vi.mock("@/lib/cherishly/client", () => ({
  backendUrl: () => BACKEND,
  backendKey: () => "public-key",
  db: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: "login" } } }),
    },
    functions: {
      invoke: async () => {
        const home = "open-dating";
        const opened = await server.newHandle({ user: USER, did: DID, home, token: TOKEN });
        return { data: { ok: true, did: DID, ...opened, spaceUri: OWN, pdsUrl: PDS }, error: null };
      },
    },
  }),
}));

async function atHome(url: URL, init: RequestInit): Promise<Response> {
  if (new Headers(init.headers).get("authorization") !== `Bearer ${TOKEN}`)
    return Response.json({ error: "AuthMissing" }, { status: 401 });
  const method = url.pathname.replace("/xrpc/com.atproto.", "");
  const request = new Request(url, { ...init, duplex: "half" } as RequestInit);
  const place =
    method === "space.putRecord"
      ? ((await request.json()) as Value)
      : (Object.fromEntries(url.searchParams) as Value);
  const at = `${place["space"]}/${place["collection"]}/`;
  switch (method) {
    case "space.getRecord": {
      const value = records.get(`${at}${place["rkey"]}`);
      return value
        ? Response.json({ value })
        : Response.json({ error: "RecordNotFound" }, { status: 404 });
    }
    case "space.listRecords": {
      // one record a page, so that going on to the next page is tried as well
      const found = [...records].filter(([key]) => key.startsWith(at));
      const from = Number(place["cursor"] ?? 0);
      const page = found.slice(from, from + 1).map(([key, value]) => ({
        rkey: key.slice(at.length),
        value,
      }));
      return Response.json({
        records: page,
        ...(from + 1 < found.length ? { cursor: `${from + 1}` } : {}),
      });
    }
    case "space.putRecord":
      records.set(`${at}${place["rkey"]}`, place["record"] as Value);
      return Response.json({ uri: "at", cid: "bafy" });
    case "repo.uploadBlob": {
      const type = request.headers.get("content-type") ?? "";
      const file = new Blob([await request.arrayBuffer()], { type });
      const id = `bafkrei${"b".repeat(50)}${"abcdefgh"[files.size]}a`;
      files.set(id, file);
      const ref = { $link: id };
      return Response.json({ blob: { $type: "blob", ref, mimeType: type, size: file.size } });
    }
    case "space.getBlob": {
      const file = files.get(String(place["cid"]));
      return file
        ? new Response(file, { headers: { "content-type": file.type } })
        : Response.json({ error: "BlobNotFound" }, { status: 404 });
    }
    case "space.getDelegationToken":
      return Response.json({ token: `proof for ${place["space"]}` });
  }
  throw new Error(`Unexpected call: ${method}`);
}

const row = { did: DID, home: "open-dating", own_password_at: null };
const query = {
  select: () => query,
  eq: () => query,
  maybeSingle: async () => ({ data: row, error: null }),
};
const clients = () => ({
  auth: {
    auth: {
      getUser: async (login: string) => ({
        data: { user: login === "login" ? { id: USER, email_confirmed_at: "2026-11-16" } : null },
        error: null,
      }),
    },
  },
  admin: { from: () => query },
});

beforeAll(async () => {
  const env: Record<string, string> = {
    ODP_MANAGED_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  };
  vi.stubGlobal("Deno", { env: { get: (name: string) => env[name] } });
  vi.stubGlobal("window", { location: { origin: "https://cherishly.love" } });
  // by name only: the server's code is written for Deno, which the app's type check does not know
  const module = "../../../supabase/functions/odp-managed/account-call.ts";
  server = (await import(/* @vite-ignore */ module)) as Server;
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.origin === PDS) return await atHome(url, init);
    asked.push(url.href);
    const answer = await server.answerAccountCall(new Request(url, init), clients, {});
    const copy = answer.clone();
    seen.push(`${[...copy.headers].join()} ${await copy.text()}`);
    return answer;
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  [records, files, seen, asked] = [new Map(), new Map(), [], []];
});

const household: Household = {
  id: "h1",
  kind: "single",
  display_name: "Anna",
  about: "Hello",
  people: [
    {
      id: "p1",
      name: "Anna",
      age: 34,
      genders: ["Woman"],
      boundaries: [],
      interests: [],
      joined: true,
    },
  ],
  picture: "",
  picture_kind: "none",
  verified: false,
  last_active: "2026-11-16T00:00:00Z",
};
const listing: Listing = {
  id: "l1",
  household_id: "h1",
  meet: ["Man"],
  open_to: ["dating"],
  where: ["vrchat"],
  headline: "Dating",
  note: "Hello",
  boundaries: [],
  when: { kind: "open" },
  status: "on",
  posted_via: "person",
  created_at: "2026-11-16T00:00:00Z",
  last_confirmed_at: "2026-11-16T00:00:00Z",
};

it("saving, hiding, showing, pictures, videos and chats all work, and no token reaches the browser", async () => {
  const { restoreSpace } = await import("./auth");
  const connection = (await restoreSpace())!;
  expect(connection).toMatchObject({ did: DID, managed: true, ownerSpace: true });
  const { space } = connection;

  // a profile, changed, hidden and shown again
  expect(await space.getProfile(DID)).toBeNull();
  await space.saveProfile(DID, household);
  await space.saveListing(DID, listing);
  await space.saveProfile(DID, { ...household, about: "Changed" });
  expect((await space.getProfile(DID))?.["about"]).toBe("Changed");
  for (const status of ["off", "on"] as const) {
    await space.saveListing(DID, { ...listing, status });
    expect((await space.getListing(DID))?.["status"]).toBe(status);
  }
  expect(records.size).toBe(2);

  // a picture and a video of the largest size
  const picture = new Blob([new Uint8Array(1024 * 1024).fill(1)], { type: "image/webp" });
  const clip = new Blob([new Uint8Array(16 * 1024 * 1024).fill(2)], { type: "video/mp4" });
  const image = await space.uploadBlob(picture);
  const video = await space.uploadBlob(clip);
  const profile = (await space.getProfile(DID))!;
  await space.putRawRecord(DID, PROFILE, {
    ...profile,
    images: [{ image, kind: "photo", alt: "Profile picture" }],
    picture: image,
    pictureKind: "photo",
    videos: [{ video, poster: image, durationMs: 4000, alt: "Profile video" }],
  });
  for (const [saved, sent] of [
    [image, picture],
    [video, clip],
  ] as const) {
    const back = await space.getBlob(DID, (saved["ref"] as { $link: string }).$link);
    expect([back.type, back.size]).toEqual([sent.type, sent.size]);
  }
  await expect(
    space.uploadBlob(new Blob([new Uint8Array(1024 * 1024 + 1)], { type: "image/webp" })),
  ).rejects.toMatchObject({ status: 413, message: "Use a picture under 1 MB." });

  // the chats of other apps, page by page
  const chat = { $type: "com.opendatingprotocol.chat", createdAt: "2026-12-01T00:00:00Z" };
  records.set(`${CHATS}/com.opendatingprotocol.chat/one`, { ...chat, app: "Other" });
  records.set(`${CHATS}/com.opendatingprotocol.chat/two`, { ...chat, app: "Other" });
  let chats = 0;
  await readAllChats(
    (path, params) => homeCall(connection.request, path, { query: params }),
    DID,
    async (some) => {
      chats += some.length;
      return null;
    },
  );
  expect(chats).toBe(2);

  // the proof for reading other people's older profiles
  expect(await connection.delegationToken()).toMatch(/^proof for at:space\/did:plc:/);

  // what the app never does is not possible with what it holds
  for (const call of ["server.updateEmail", "server.createAppPassword", "space.deleteSpace"])
    expect((await connection.request(`/xrpc/com.atproto.${call}`)).status).toBe(403);

  expect(new Set(asked)).toEqual(new Set([`${BACKEND}/functions/v1/odp-managed`]));
  for (const answer of seen)
    for (const word of [TOKEN, "accessJwt"]) expect(answer.includes(word)).toBe(false);
});
