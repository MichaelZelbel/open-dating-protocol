import { describe, expect, it } from "vitest";
import { createDemoState } from "@/protocol/demo-data";
import type { State } from "@/protocol/types";
import { mcpForKey } from "./mcp-key";
import { queuesCheck } from "./check-queue";
import type { Rpc } from "./rpc";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

function fakeDb(refuse?: { fn: string; message: string; hint: string }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const state: State = createDemoState(new Date());
  const rpc: Rpc = async (fn, args) => {
    calls.push({ fn, args });
    if (fn === "assistant_key_ok") return { data: args["p_key"] === "plk_good", error: null };
    if (fn === "assistant_view") return { data: { person_id: "p_sam", state }, error: null };
    if (refuse && fn === refuse.fn)
      return { data: null, error: { message: refuse.message, hint: refuse.hint } };
    return { data: { ok: true }, error: null };
  };
  return { rpc, calls, state };
}

const msg = (name: string, args: Json = {}) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name, arguments: args },
  });

async function run(rpc: Rpc, name: string, args: Json = {}) {
  const r = await mcpForKey(rpc, "plk_good", msg(name, args));
  return (r?.body as Json)["result"];
}

// Each tool calls the app's own database function with the key; the database records the door.
const CASES: { tool: string; args: Json; fn: string; sent: Json }[] = [
  {
    tool: "block_profile",
    args: { account_id: "hh_1" },
    fn: "block_household",
    sent: { p_household_id: "hh_1" },
  },
  {
    tool: "unblock_profile",
    args: { account_id: "hh_1" },
    fn: "unblock_household",
    sent: { p_household_id: "hh_1" },
  },
  { tool: "list_blocked_profiles", args: {}, fn: "my_blocks", sent: {} },
  {
    tool: "report_profile",
    args: { account_id: "hh_1", kind: "selling", conversation_id: "cv_1", block: true },
    fn: "report_household",
    sent: {
      p_household_id: "hh_1",
      p_reason: "",
      p_conversation_id: "cv_1",
      p_block: true,
      p_kind: "selling",
    },
  },
  {
    tool: "report_profile",
    args: { account_id: "hh_2", kind: "underage" },
    fn: "report_household",
    sent: {
      p_household_id: "hh_2",
      p_reason: "",
      p_conversation_id: null,
      p_block: false,
      p_kind: "underage",
    },
  },
  {
    tool: "withdraw_like",
    args: { like_id: "kn_1" },
    fn: "withdraw_like",
    sent: { p_like_id: "kn_1" },
  },
  {
    tool: "show_profile",
    args: { profile_id: "li_x" },
    fn: "turn_back_on",
    sent: { p_listing_id: "li_x" },
  },
  {
    tool: "update_my_details",
    args: { about: "Hello", home_base: "Berlin" },
    fn: "update_profile",
    sent: { p_about: "Hello", p_home_base: "Berlin" },
  },
  {
    tool: "update_partner_details",
    args: { person_id: "p_2", name: "Alex" },
    fn: "update_partner",
    sent: { p_person_id: "p_2", p_name: "Alex" },
  },
  {
    tool: "mark_conversation_read",
    args: { conversation_id: "cv_1" },
    fn: "mark_conversation_read",
    sent: { p_conversation_id: "cv_1" },
  },
  {
    tool: "note_earlier_chat",
    args: { conversation_id: "old_3k", note: "the lighthouse" },
    fn: "note_earlier_chat",
    sent: { p_chat_id: "old_3k", p_note: "the lighthouse" },
  },
  { tool: "get_email_notifications", args: {}, fn: "my_settings", sent: {} },
  {
    tool: "set_email_notifications",
    args: { on: false },
    fn: "set_email_notifications",
    sent: { p_on: false },
  },
  { tool: "get_partner_invites", args: {}, fn: "my_invites", sent: {} },
  {
    tool: "accept_partner_invite",
    args: { token: "abc" },
    fn: "accept_invite",
    sent: { p_token: "abc" },
  },
];

describe("the door tools that call one database function with the key", () => {
  for (const c of CASES) {
    it(`${c.tool} calls ${c.fn} with the key`, async () => {
      const { rpc, calls } = fakeDb();
      const out = await run(rpc, c.tool, c.args);
      expect(out.isError).toBeUndefined();
      expect(calls.at(-1)).toEqual({ fn: c.fn, args: { ...c.sent, p_key: "plk_good" } });
    });
  }

  it("every tool that saves a profile text or a report calls a function the check queue lists", () => {
    for (const tool of ["report_profile", "update_my_details", "update_partner_details"]) {
      const c = CASES.find((x) => x.tool === tool)!;
      expect(queuesCheck(c.fn), `${tool} -> ${c.fn}`).toBe(true);
    }
  });

  it("show_profile finds the account's own profile when none is named", async () => {
    const { rpc, calls, state } = fakeDb();
    await run(rpc, "show_profile");
    const own = state.listings.find(
      (l) =>
        l.household_id === state.households.find((h) => h.people.some((p) => p.id === "p_sam"))?.id,
    );
    expect(calls.at(-1)?.args["p_listing_id"]).toBe(own?.id);
  });

  it("reads a partner invite from a /join link, without the key", async () => {
    const { rpc, calls } = fakeDb();
    await run(rpc, "get_partner_invite", { token: "https://cherishly.love/join/tok_9?x=1" });
    expect(calls.at(-1)).toEqual({ fn: "invite_info", args: { p_token: "tok_9" } });
  });

  it("a malformed token reaches the database as it is, and is not an opaque failure", async () => {
    const { rpc, calls } = fakeDb();
    const out = await run(rpc, "get_partner_invite", { token: "https://x.test/join/%E0%A4%A" });
    expect(out.isError).toBeUndefined();
    expect(calls.at(-1)?.args["p_token"]).toBe("%E0%A4%A");
  });

  it("every personal-address tool the door declares has a handler, and every handler a tool", async () => {
    const { TOOLS } = await import("@/protocol/mcp");
    const { DOOR_CALLS } = await import("./mcp-key-door");
    const names = TOOLS.map((t) => t.name);
    for (const name of Object.keys(DOOR_CALLS)) expect(names, name).toContain(name);
    for (const tool of TOOLS.filter((t) => t.personalOnly)) {
      const { rpc } = fakeDb();
      const out = await run(rpc, tool.name, {});
      // refused for missing arguments is fine; "unknown_tool" means nobody handles it
      expect(JSON.stringify(out), tool.name).not.toContain("unknown_tool");
    }
  });

  it("shows the app's own refusal, in the app's words", async () => {
    const { rpc } = fakeDb({
      fn: "block_household",
      message:
        "Your person has not allowed the assistant to block profiles. Only they can change that, on Your account in the app.",
      hint: "not_permitted",
    });
    const out = await run(rpc, "block_profile", { account_id: "hh_1" });
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(
      /not allowed the assistant to block profiles.*\(not_permitted\)/,
    );
  });

  it("needs its arguments, and lists only with a key", async () => {
    const { rpc } = fakeDb();
    expect((await run(rpc, "block_profile", {})).isError).toBe(true);
    expect((await run(rpc, "set_email_notifications", {})).isError).toBe(true);
    const demo = await (
      await import("@/protocol/mcp")
    ).mcpHandle("POST", null, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const names = ((demo.body as Json)["result"]["tools"] as { name: string }[]).map((t) => t.name);
    expect(names).not.toContain("block_profile");
  });

  it("keeps profile-home sessions behind the server bridge", async () => {
    const { rpc } = fakeDb();
    const calls: unknown[] = [];
    const home = {
      call: async (operation: string, args?: Record<string, unknown>) => {
        calls.push({ operation, args });
        return { ok: true };
      },
    };
    const picture = await mcpForKey(
      rpc,
      "plk_good",
      msg("add_profile_picture", {
        source: "data:image/png;base64,AAAA",
        picture_kind: "avatar",
      }),
      undefined,
      undefined,
      home,
    );
    expect((picture?.body as Json)["result"]["isError"]).not.toBe(true);
    await mcpForKey(
      rpc,
      "plk_good",
      msg("set_profile_backup", { on: false }),
      undefined,
      undefined,
      home,
    );
    await mcpForKey(rpc, "plk_good", msg("download_profile"), undefined, undefined, home);
    expect(calls).toEqual([
      {
        operation: "add-picture",
        args: { source: "data:image/png;base64,AAAA", picture_kind: "avatar" },
      },
      { operation: "set-backup", args: { enabled: false } },
      { operation: "download-profile", args: undefined },
    ]);
  });
});
