// The door tools that only call one database function with the personal key: the same function the
// app calls for the same action, so its checks, limits and "via assistant" record apply unchanged.
import { accountProfile, str } from "@/protocol/mcp";
import { ProtocolError } from "@/protocol/rules";
import type { State } from "@/protocol/types";
import type { AssistantHome } from "./mcp-key";
import { call, type Rpc } from "./rpc";

type Args = Record<string, unknown>;
type Run = (
  rpc: Rpc,
  key: string,
  a: Args,
  view: () => Promise<{ person_id: string; state: State }>,
  home?: AssistantHome,
) => Promise<unknown>;

/**
 * Changes the profile's words, hides it or shows it again. The server makes the change in the database
 * and in the record in the member's own account (odp-managed, assistant-change.ts): the record is what
 * every refresh writes back here. Without it the database is all there is.
 */
export async function changeProfile(
  rpc: Rpc,
  key: string,
  home: AssistantHome | undefined,
  action: "edit_listing" | "remove_listing" | "turn_back_on" | "update_profile" | "update_partner",
  values: Args,
): Promise<unknown> {
  if (!home) return call(rpc, action, { ...values, p_key: key });
  return ((await home.call("change", { action, values })) as { value?: unknown }).value;
}

/** The token of an invite given as a token or as a /join/<token> link. */
function inviteToken(v: unknown): string {
  const given = str(v, "token").trim();
  const last = given.split("?")[0]!.split("#")[0]!.replace(/\/+$/, "").split("/").pop()!;
  try {
    return decodeURIComponent(last);
  } catch {
    return last; // not a valid escape: the database answers with the dead-invite refusal
  }
}

function onOff(v: unknown): boolean {
  if (typeof v !== "boolean")
    throw new ProtocolError("bad_input", "on is required (true or false).");
  return v;
}

// Chats that can only be read (0107) have functions of their own in the database, so that nothing about
// the other side can slip into an answer. An assistant reads them with the same two tools.

export async function listChats(rpc: Rpc, key: string): Promise<unknown[]> {
  const chats = await call<unknown[]>(rpc, "list_conversations", { p_key: key });
  const earlier = await call<unknown[]>(rpc, "list_earlier_chats", { p_key: key }).catch(
    (e: unknown) => {
      // a database that does not have them yet
      if (e instanceof ProtocolError && e.code === "function_missing") return [];
      throw e;
    },
  );
  return [...(chats ?? []), ...(earlier ?? [])];
}

export async function readEarlier(rpc: Rpc, key: string, id: string, a: Args): Promise<unknown> {
  if (typeof a["after"] === "string")
    throw new ProtocolError(
      "bad_input",
      'Nothing new comes into a chat that can only be read. Use "before" to read further back.',
    );
  const limit = typeof a["limit"] === "number" ? a["limit"] : 50;
  const chat = await call<{ opened_as?: string }>(rpc, "read_earlier_chat", {
    p_chat_id: id,
    p_before: typeof a["before"] === "string" ? a["before"] : null,
    p_limit: limit,
    p_key: key,
  });
  // both people are here now: it is one of the open chats, under another id
  if (!chat.opened_as) return chat;
  return call(rpc, "read_messages", {
    p_conversation_id: chat.opened_as,
    p_before: null,
    p_after: null,
    p_limit: limit,
    p_key: key,
  });
}

export const DOOR_CALLS: Record<string, Run> = {
  block_profile: (rpc, key, a) =>
    call(rpc, "block_household", {
      p_household_id: str(a["account_id"], "account_id"),
      p_key: key,
    }),
  unblock_profile: (rpc, key, a) =>
    call(rpc, "unblock_household", {
      p_household_id: str(a["account_id"], "account_id"),
      p_key: key,
    }),
  list_blocked_profiles: (rpc, key) => call(rpc, "my_blocks", { p_key: key }),
  report_profile: (rpc, key, a) =>
    call(rpc, "report_household", {
      p_household_id: str(a["account_id"], "account_id"),
      p_reason: typeof a["reason"] === "string" ? a["reason"] : "",
      p_conversation_id: typeof a["conversation_id"] === "string" ? a["conversation_id"] : null,
      p_block: a["block"] === true,
      p_kind: typeof a["kind"] === "string" ? a["kind"] : "other",
      p_key: key,
    }),
  withdraw_like: (rpc, key, a) =>
    call(rpc, "withdraw_like", { p_like_id: str(a["like_id"], "like_id"), p_key: key }),
  show_profile: async (rpc, key, a, view, home) => {
    const given = a["profile_id"];
    let id: string;
    if (typeof given === "string" && given.trim()) id = given.trim();
    else {
      const v = await view();
      id = accountProfile(v.state, v.person_id, undefined).id;
    }
    return changeProfile(rpc, key, home, "turn_back_on", { p_listing_id: id });
  },
  update_my_details: (rpc, key, a, _view, home) =>
    changeProfile(rpc, key, home, "update_profile", {
      ...(a["genders"] !== undefined ? { p_genders: a["genders"] } : {}),
      ...(a["about"] !== undefined ? { p_about: a["about"] } : {}),
      ...(a["home_base"] !== undefined ? { p_home_base: a["home_base"] } : {}),
    }),
  update_partner_details: (rpc, key, a, _view, home) =>
    changeProfile(rpc, key, home, "update_partner", {
      p_person_id: str(a["person_id"], "person_id"),
      ...(a["name"] !== undefined ? { p_name: a["name"] } : {}),
      ...(a["age"] !== undefined ? { p_age: a["age"] } : {}),
      ...(a["genders"] !== undefined ? { p_genders: a["genders"] } : {}),
    }),
  mark_conversation_read: (rpc, key, a) =>
    call(rpc, "mark_conversation_read", {
      p_conversation_id: str(a["conversation_id"], "conversation_id"),
      p_key: key,
    }),
  note_earlier_chat: (rpc, key, a) =>
    call(rpc, "note_earlier_chat", {
      p_chat_id: str(a["conversation_id"], "conversation_id"),
      p_note: typeof a["note"] === "string" ? a["note"] : "",
      p_key: key,
    }),
  get_email_notifications: (rpc, key) => call(rpc, "my_settings", { p_key: key }),
  set_email_notifications: (rpc, key, a) =>
    call(rpc, "set_email_notifications", { p_on: onOff(a["on"]), p_key: key }),
  get_partner_invites: async (rpc, key) => ({
    invites: await call<{ token: string }[]>(rpc, "my_invites", { p_key: key }),
  }),
  get_partner_invite: (rpc, _key, a) =>
    call(rpc, "invite_info", { p_token: inviteToken(a["token"]) }),
  accept_partner_invite: (rpc, key, a) =>
    call(rpc, "accept_invite", { p_token: inviteToken(a["token"]), p_key: key }),
};
