// How the browser of a member whose account Cherishly keeps reaches that account (SPEC.md §14). It never
// holds the account's token: with it, whoever steals a login could change the address at the home and own
// the account for good. It gets a sealed handle that means nothing outside this server, and sends each call
// here with it. Only what the app does in a profile and its chats is passed on, rebuilt from checked fields.
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHAT_COLLECTION, CHAT_MESSAGE_COLLECTION, chatSpaceUri } from "../_shared/chat-copies.ts";
import { HOME_BUSY, HomeBusy, homeFetch } from "../_shared/home-fetch.ts";
import { homeById, homeConfig, type HomeConfig } from "../_shared/homes.ts";
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES } from "../_shared/media-limits.ts";
import {
  LISTING_COLLECTION,
  normalizeConfiguredSpaceUri,
  ownerSpaceUri,
  PROFILE_COLLECTION,
} from "../_shared/owner-spaces.ts";
import { readJsonObject, throwAway, throwAwayBody } from "../_shared/request-json.ts";
import { appName } from "../_shared/settings.ts";
import { b64url, derivedKey, fromB64url } from "./derived-key.ts";

/** The call to pass on, as it would stand after `/xrpc/`; the body is the request's own. */
export const CALL_HEADER = "x-account-call";
export const HANDLE_HEADER = "x-account-handle";

/** Shorter than the two hours a home's token lives, so a handle never outlives its token. */
const HANDLE_MS = 10 * 60_000;
const HANDLE_LABEL = "cherishly odp-managed account handle v1";
/** What the home takes for one record. */
const RECORD_BYTES = 1_000_000;
/** A picture or video of a member on a slow line takes a while. The function itself ends after 150 seconds. */
const MEDIA_MS = 140_000;
const PICTURES = ["image/jpeg", "image/png", "image/webp"];
const VIDEOS = ["video/mp4", "video/webm"];

type Handle = { user: string; did: string; home: string; token: string; until: number };
const handleKey = () =>
  derivedKey(HANDLE_LABEL, { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]);

export async function sealHandle(content: Handle): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = new TextEncoder().encode(JSON.stringify(content));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await handleKey(), text);
  return `${b64url(iv)}.${b64url(new Uint8Array(sealed))}`;
}

/** What the browser gets instead of the token, with the seconds it lasts. */
export const newHandle = async (content: Omit<Handle, "until">) => ({
  handle: await sealHandle({ ...content, until: Date.now() + HANDLE_MS }),
  expiresIn: HANDLE_MS / 1000,
});

async function openHandle(sealed: string): Promise<Handle | null> {
  try {
    const [iv = "", text = ""] = sealed.split(".");
    const open = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64url(iv) },
      await handleKey(),
      fromB64url(text),
    );
    return JSON.parse(new TextDecoder().decode(open)) as Handle;
  } catch {
    return null;
  }
}

/** Not a call the app makes. The message is for the log and never holds anything from the request. */
class Refused extends Error {}
/** An answer in the way a home gives it, which is what the browser's code reads. */
class Reply extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Call = {
  /** what stands after `/xrpc/` */
  path: string;
  init?: RequestInit & { duplex?: "half" };
  /** what moves: a record or a list, a file to the home, or a file from it */
  moves: "json" | "upload" | "file";
  /** set once a file on its way turned out to be too large */
  failed?: () => Reply | undefined;
  /** reads what the home did not take of a file */
  rest?: () => Promise<void>;
};
type Fields = (name: string) => unknown;

const text = (value: unknown, form: RegExp, what: string): string => {
  if (typeof value !== "string" || !form.test(value)) throw new Refused(what);
  return value;
};
const recordKey = (value: unknown) => text(value, /^(?!\.{1,2}$)[\w.:~-]{1,512}$/, "a record key");
const get = (
  method: string,
  params: Record<string, string>,
  moves: Call["moves"] = "json",
): Call => ({ path: `${method}?${new URLSearchParams(params)}`, moves });

/** Where in the member's own account: `spaces` names the Spaces, and what may be asked for in each. */
function placeIn(spaces: Record<string, string[]>, field: Fields, did: string) {
  if (field("repo") !== did) throw new Refused("another account");
  const space = String(field("space"));
  if (!Object.hasOwn(spaces, space)) throw new Refused("another Space");
  const collection = String(field("collection"));
  if (!spaces[space]!.includes(collection)) throw new Refused("another collection");
  return { space, repo: did, collection };
}

function upload(request: Request): Call {
  const type = request.headers.get("content-type") ?? "";
  const video = VIDEOS.includes(type);
  if (!video && !PICTURES.includes(type)) throw new Refused("another kind of file");
  if (!request.body) throw new Refused("no file");
  const limit = video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  const tooLarge = () =>
    new Reply(413, "BlobTooLarge", `Use a ${video ? "video under 16" : "picture under 1"} MB.`);
  if (Number(request.headers.get("content-length")) > limit) throw tooLarge();
  // passed on as it comes, so a video is never held here whole; the length above may be missing or false
  let bytes = 0;
  let failed: Reply | undefined;
  const reader = request.body.getReader();
  const counted = new ReadableStream<Uint8Array>({
    async pull(to) {
      const { done, value } = await reader.read();
      if (done) return to.close();
      bytes += value.byteLength;
      if (bytes <= limit) to.enqueue(value);
      else to.error((failed = tooLarge()));
    },
  });
  return {
    path: "com.atproto.repo.uploadBlob",
    init: { method: "POST", headers: { "content-type": type }, body: counted, duplex: "half" },
    moves: "upload",
    failed: () => failed,
    rest: () => throwAway(reader),
  };
}

/**
 * The one list of what a browser may do in an account Cherishly keeps: exactly the calls of
 * src/lib/open-dating (space.ts, gallery.ts, bridge.ts, chat-import.ts, reader.ts) for such an account.
 * Never the address, a password, an app password, the identity, or closing the account.
 */
async function checkedCall(request: Request, did: string, config: HomeConfig): Promise<Call> {
  const [method = "", query = ""] = (request.headers.get(CALL_HEADER) ?? "").split(/\?(.*)/s);
  const own = ownerSpaceUri(did);
  const profile = { [own]: [PROFILE_COLLECTION, LISTING_COLLECTION] };
  const given = new URLSearchParams(query);
  const field: Fields = (name) => given.get(name);
  switch (method) {
    case "com.atproto.space.getRecord":
      return get(method, { ...placeIn(profile, field, did), rkey: recordKey(field("rkey")) });
    case "com.atproto.space.listRecords": {
      const chats = { [chatSpaceUri(did)]: [CHAT_COLLECTION, CHAT_MESSAGE_COLLECTION] };
      const cursor = field("cursor");
      return get(method, {
        ...placeIn({ ...profile, ...chats }, field, did),
        limit: text(field("limit") ?? "100", /^([1-9]\d?|100)$/, "a limit"),
        ...(cursor === null ? {} : { cursor: text(cursor, /^[^]{1,1000}$/, "a cursor") }),
      });
    }
    case "com.atproto.space.putRecord": {
      const read = await readJsonObject(request, RECORD_BYTES);
      if ("error" in read) throw new Reply(read.status, "InvalidRequest", read.error);
      const body = read.value;
      const place = placeIn(profile, (name) => body[name], did);
      const record = body.record as Record<string, unknown> | null | undefined;
      if (record?.$type !== place.collection) throw new Refused("another kind of record");
      const change = { ...place, rkey: recordKey(body.rkey), record, validate: false };
      return {
        path: method,
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(change),
        },
        moves: "json",
      };
    }
    case "com.atproto.repo.uploadBlob":
      return upload(request);
    case "com.atproto.space.getBlob": {
      if (field("space") !== own) throw new Refused("another Space");
      if (field("repo") !== did) throw new Refused("another account");
      const cid = text(field("cid"), /^[A-Za-z0-9]{1,128}$/, "a file");
      return get(method, { space: own, repo: did, cid }, "file");
    }
    case "com.atproto.space.getDelegationToken": {
      // Proves to the shared Space that this member is in it, so that others' older profiles can be read.
      // Never for their own profile: that proof connects the account to a login (odp-bind/connect-account.ts).
      const space = normalizeConfiguredSpaceUri(String(field("space")));
      if (!config.homes.some((home) => home.endpoints.sharedSpace === space))
        throw new Refused("another Space");
      return get(method, { space });
    }
    default:
      throw new Refused("not on the list");
  }
}

/** Who asks, and the account of theirs that the handle opens. */
async function openAccount(request: Request, auth: SupabaseClient, admin: SupabaseClient) {
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
  const [{ data, error }, handle] = await Promise.all([
    auth.auth.getUser(bearer),
    openHandle(request.headers.get(HANDLE_HEADER) ?? ""),
  ]);
  if (error || !data.user?.email_confirmed_at)
    throw new Reply(401, "SignInRequired", `Sign in to ${appName()} first`);
  if (!handle) throw new Refused("a handle that was not made here");
  if (handle.user !== data.user.id) throw new Refused("somebody else's handle");
  // The account may have been passed on, moved, or taken over by its owner since: then the browser asks anew.
  const { data: row, error: rowError } = await admin
    .from("odp_managed_accounts")
    .select("did,home,own_password_at")
    .eq("user_id", handle.user)
    .maybeSingle();
  if (rowError) throw rowError;
  const config = homeConfig();
  const home = homeById(config, handle.home);
  if (
    handle.until <= Date.now() ||
    row?.did !== handle.did ||
    row.own_password_at ||
    homeById(config, row.home).id !== home.id
  )
    throw new Reply(401, "HandleExpired", "Your profile needs to be opened again. Try again.");
  return { handle, home, config };
}

/** One call of the member's browser to their own account, passed on and answered as the home answers. */
export async function answerAccountCall(
  request: Request,
  clients: () => { auth: SupabaseClient; admin: SupabaseClient },
  cors: Record<string, string>,
): Promise<Response> {
  const refuse = (status: number, error: string, message?: string) =>
    new Response(JSON.stringify({ error, message }), { status, headers: cors });
  let call: Call | undefined;
  // An answer before the end of the request would not arrive (throwAway says why).
  const wholeRequest = () => call?.rest?.() ?? throwAwayBody(request);
  try {
    const { auth, admin } = clients();
    const { handle, home, config } = await openAccount(request, auth, admin);
    call = await checkedCall(request, handle.did, config);
    const response = await homeFetch(`${home.pdsUrl}/xrpc/${call.path}`, {
      ...call.init,
      headers: { ...call.init?.headers, authorization: `Bearer ${handle.token}` },
      signal: AbortSignal.timeout(call.moves === "json" ? 10_000 : MEDIA_MS),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      await wholeRequest();
      return refuse(
        response.status,
        typeof said?.error === "string" ? said.error.slice(0, 80) : "RequestFailed",
        typeof said?.message === "string" ? said.message.slice(0, 300) : undefined,
      );
    }
    const type = response.headers.get("content-type") ?? "";
    const known = [...PICTURES, ...VIDEOS].includes(type) ? type : "application/octet-stream";
    return new Response(response.body, {
      headers: {
        ...cors,
        "content-type": call.moves === "file" ? known : "application/json",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (caught) {
    const error = call?.failed?.() ?? caught;
    await wholeRequest();
    if (error instanceof Reply) return refuse(error.status, error.code, error.message);
    if (error instanceof HomeBusy) return refuse(error.status, error.code, HOME_BUSY);
    if (error instanceof Refused) {
      console.warn("Refused a call to a member's account:", error.message);
      return refuse(403, "Refused", `${appName()} does not do this in your account.`);
    }
    // an error of `fetch` names the whole address, and with it the member
    console.error("A call to a member's account failed:", (error as Error).name);
    return refuse(503, "HomeUnavailable", "Your profile could not be reached. Try again.");
  }
}
