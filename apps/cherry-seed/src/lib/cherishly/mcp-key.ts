// The assistant door with a personal key: every MCP tool runs for the key's person on the real
// browse in the database, with the publishable key only. The key itself is the credential: the
// database hashes it, finds the person, and applies that person's mandate (db/migrations/0003).
//
// - Writes (create_profile, change_profile, hide_profile, send_like, reply_to_like, send_message) and
//   the chat reads (list_conversations, read_messages) call the same database functions the app
//   calls, with p_key: same checks, same limits, same records.
// - The reads (whoami, find_matching_profiles, get_profile, list_likes) take Browse as
//   that person may see it (assistant_view, built by the same rules as the row policies) and
//   answer with the protocol's own read functions on that copy.
// - The tools and the whoami answer the extensions add (src/extensions) run through their own
//   functions with the same p_key.
import { extensionTools, whoamiExtras } from "@/extensions/registry";
import { appName } from "@/config/settings";
import { householdOfPerson, whoami } from "@/protocol/ops";
import {
  accountProfile,
  changedListing,
  hasListingChange,
  mcpHandle,
  NO_PROFILE_YET,
  listingFromArgs,
  str,
  tagCatalogue,
  TOOLS,
  type McpReply,
  type ToolCaller,
  isPlain,
} from "@/protocol/mcp";
import { isEarlierChat, ProtocolError } from "@/protocol/rules";
import { MemoryStore } from "@/protocol/store";
import type { AppChoices, Mandate, OpenTo, Person, State } from "@/protocol/types";
import { changeProfile, DOOR_CALLS, listChats, readEarlier } from "./mcp-key-door";
import { call, type Rpc } from "./rpc";

const READS = new Set(["find_matching_profiles", "get_profile", "list_likes"]);

const TOOL_SWITCH: Partial<Record<string, keyof Mandate["may"]>> = {
  find_matching_profiles: "browse",
  get_profile: "browse",
  list_likes: "browse",
  block_profile: "browse",
  unblock_profile: "browse",
  list_blocked_profiles: "browse",
  report_profile: "browse",
  create_profile: "post_listings",
  change_profile: "post_listings",
  hide_profile: "post_listings",
  show_profile: "post_listings",
  update_my_details: "post_listings",
  update_partner_details: "post_listings",
  get_intimate_tag_settings: "post_listings",
  list_profile_media: "post_listings",
  add_profile_picture: "post_listings",
  add_profile_video: "post_listings",
  remove_profile_media: "post_listings",
  reorder_profile_media: "post_listings",
  change_profile_picture_kind: "post_listings",
  get_profile_home: "post_listings",
  get_partner_invites: "post_listings",
  set_profile_backup: "post_listings",
  download_profile: "post_listings",
  send_like: "send_likes",
  withdraw_like: "send_likes",
  reply_to_like: "answer_likes",
  list_conversations: "chat",
  read_messages: "chat",
  send_message: "chat",
  mark_conversation_read: "chat",
  note_earlier_chat: "chat",
};

type WritePortableInterests = (profileId: string | undefined, people: unknown) => Promise<void>;
export type PortableIntimate = {
  get: () => Promise<unknown>;
  save: (settings: unknown) => Promise<void>;
  view: (personIds: string[]) => Promise<Record<string, string[]>>;
};
export type AssistantHome = {
  call: (operation: string, args?: Record<string, unknown>) => Promise<unknown>;
};

export function keyCaller(
  rpc: Rpc,
  key: string,
  writePortableInterests?: WritePortableInterests,
  intimate?: PortableIntimate,
  offered?: readonly OpenTo[],
  home?: AssistantHome,
): ToolCaller {
  const plain = isPlain(offered);
  const notOffered = () => new ProtocolError("bad_tags", "This app does not offer these settings.");
  const view = () =>
    call<{ person_id: string; state: State }>(rpc, "assistant_view", { p_key: key });
  return async (name, a) => {
    if (
      offered &&
      name === "find_matching_profiles" &&
      typeof a["open_to"] === "string" &&
      !offered.includes(a["open_to"] as OpenTo)
    )
      throw new ProtocolError(
        "bad_input",
        `This app does not offer that choice. It offers: ${offered.join(", ")}.`,
      );
    if (name === "whoami") {
      const { state, person_id } = await view();
      const result = whoami({ store: new MemoryStore(() => state), actor: person_id });
      const tools = TOOLS.filter(({ name }) => {
        if (plain && name === "get_intimate_tag_settings") return false;
        if (name === "create_profile" && !result.household) return Boolean(home);
        const permission = TOOL_SWITCH[name];
        return permission === undefined || result.mandate.may[permission];
      }).map(({ name }) => name);
      return { ...result, ...(await whoamiExtras(rpc, key)), tools };
    }
    if (READS.has(name)) {
      const v = await view();
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw new ProtocolError("unknown_tool", `Unknown tool: ${name}`);
      const ctx = { store: new MemoryStore(() => v.state), actor: v.person_id };
      const result = await tool.run(ctx, a);
      if (intimate && (name === "get_profile" || name === "find_matching_profiles")) {
        const profiles = (Array.isArray(result) ? result : [result]) as Array<{
          household?: { people?: Person[] };
        }>;
        const candidates = new Set(
          profiles.flatMap((profile) => (profile.household?.people ?? []).map(({ id }) => id)),
        );
        const includesSelf = candidates.delete(v.person_id);
        const tagsByPerson: Record<string, string[]> = {};
        const ids = [...candidates];
        for (let i = 0; i < ids.length; i += 12) {
          const tags = await intimate
            .view(ids.slice(i, i + 12))
            .catch(() => ({}) as Record<string, string[]>);
          Object.assign(tagsByPerson, tags);
        }
        if (includesSelf || Object.keys(tagsByPerson).length) {
          const settings = (await intimate.get().catch(() => null)) as { tags?: string[] } | null;
          if (settings?.tags) tagsByPerson[v.person_id] = settings.tags;
        }
        if (Object.keys(tagsByPerson).length) {
          // Run with the authorized tags so the comparison uses the same choices as the profile.
          for (const person of v.state.households.flatMap(({ people }) => people)) {
            const tags = tagsByPerson[person.id];
            if (tags) person.intimate_tags = tags;
          }
          return tool.run({ ...ctx, store: new MemoryStore(() => v.state) }, a);
        }
      }
      return result;
    }
    switch (name) {
      case "list_tags":
        return tagCatalogue(plain);
      case "get_intimate_tag_settings":
        if (plain) throw notOffered();
        return intimate ? intimate.get() : call(rpc, "my_intimate_tags", { p_key: key });
      case "create_profile": {
        const v = await view();
        if (home)
          return home.call("create-profile", {
            listing: definedOnly(listingFromArgs(a)),
            ...(a["account"] !== undefined ? { account: a["account"] } : {}),
          });
        if (!householdOfPerson(v.state, v.person_id))
          throw new ProtocolError("no_listing", NO_PROFILE_YET);
        return call(rpc, "create_listing", { p_listing: definedOnly(listingFromArgs(a)), p_key: key });
      }
      case "change_profile": {
        // the account's profile as it is, with only the given fields changed
        const v = await view();
        const current = accountProfile(v.state, v.person_id, a["profile_id"]);
        const hasPeople = a["people"] !== undefined;
        const hasIntimate = a["intimate"] !== undefined;
        if (plain && hasIntimate) throw notOffered();
        const hasListing = hasListingChange(a);
        if (Number(hasPeople) + Number(hasIntimate) + Number(hasListing) > 1)
          throw new ProtocolError(
            "bad_tags",
            "Change ordinary tags, intimate settings, and the listing in separate calls.",
          );
        if (
          (hasPeople || hasIntimate) &&
          current.household_id !== householdOfPerson(v.state, v.person_id)?.id
        )
          throw new ProtocolError("not_permitted", "That profile is not in your person's account.");
        if (hasPeople) {
          if (!writePortableInterests)
            throw new ProtocolError(
              "portable_edit_required",
              `Edit these interests in ${appName()}.`,
            );
          await writePortableInterests(current.id, a["people"]);
        }
        if (hasIntimate) {
          if (intimate) await intimate.save(a["intimate"]);
          else await call(rpc, "save_intimate_tags", { p_key: key, p_settings: a["intimate"] });
        }
        if (hasPeople || hasIntimate) return { ok: true };
        const listing = changedListing(current, a);
        return changeProfile(rpc, key, home, "edit_listing", {
          p_listing_id: current.id,
          // The server takes only what was named, and puts it into the listing as it is at that moment.
          p_listing: home
            ? Object.fromEntries(
                Object.entries(listing)
                  .filter(([field]) => a[field] !== undefined)
                  .map(([field, value]) => [field, value ?? null]),
              )
            : definedOnly(listing),
        });
      }
      case "hide_profile": {
        const given = a["profile_id"];
        let id: string;
        if (typeof given === "string" && given.trim()) id = str(given, "profile_id");
        else {
          const v = await view();
          id = accountProfile(v.state, v.person_id, undefined).id;
        }
        const hide = (at?: AssistantHome) =>
          changeProfile(rpc, key, at, "remove_listing", { p_listing_id: id });
        // Hiding does not wait for a server that is away: hidden in the database is hidden.
        return home ? hide(home).catch(() => hide()) : hide();
      }
      case "send_like":
        return call(rpc, "send_like", {
          p_listing_id: str(a["profile_id"], "profile_id"),
          p_reason: typeof a["reason"] === "string" ? a["reason"] : "",
          ...(typeof a["kind"] === "string" ? { p_kind: a["kind"] } : {}),
          p_key: key,
        });
      case "reply_to_like":
        return call(rpc, "answer_like", {
          p_like_id: str(a["like_id"], "like_id"),
          p_answer: typeof a["answer"] === "string" ? a["answer"] : "",
          p_key: key,
        });
      case "list_conversations":
        return listChats(rpc, key);
      case "read_messages": {
        const id = str(a["conversation_id"], "conversation_id");
        if (isEarlierChat(id)) return readEarlier(rpc, key, id, a);
        return call(rpc, "read_messages", {
          p_conversation_id: id,
          p_before: typeof a["before"] === "string" ? a["before"] : null,
          p_after: typeof a["after"] === "string" ? a["after"] : null,
          p_limit: typeof a["limit"] === "number" ? a["limit"] : 50,
          p_key: key,
        });
      }
      case "send_message":
        return call(rpc, "send_message", {
          p_conversation_id: str(a["conversation_id"], "conversation_id"),
          p_text: typeof a["text"] === "string" ? a["text"] : "",
          p_key: key,
        });
      case "list_profile_media":
        return requireHome(home).call("list-media");
      case "add_profile_picture":
        return requireHome(home).call("add-picture", a);
      case "add_profile_video":
        return requireHome(home).call("add-video", a);
      case "remove_profile_media":
        return requireHome(home).call("remove-media", a);
      case "reorder_profile_media":
        return requireHome(home).call("reorder-media", a);
      case "change_profile_picture_kind":
        return requireHome(home).call("change-picture-kind", a);
      case "get_profile_home":
        return requireHome(home).call("home-settings");
      case "set_profile_backup":
        return requireHome(home).call("set-backup", {
          ...(a["on"] !== undefined ? { enabled: a["on"] } : {}),
          ...(a["backup_home"] !== undefined ? { backupHome: a["backup_home"] } : {}),
        });
      case "download_profile":
        return requireHome(home).call("download-profile");
      default: {
        const door = DOOR_CALLS[name];
        if (door) return door(rpc, key, a, view, home);
        const extra = extensionTools().find((e) => e.tool.name === name);
        if (!extra) throw new ProtocolError("unknown_tool", `Unknown tool: ${name}`);
        return extra.run(rpc, key, a);
      }
    }
  };
}

function requireHome(home?: AssistantHome): AssistantHome {
  if (!home)
    throw new ProtocolError("space_write", "The profile home is unavailable right now. Try again.");
  return home;
}

function definedOnly(o: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** One POST to /mcp with a personal key; null when the key belongs to nobody (answered with 401). */
export async function mcpForKey(
  rpc: Rpc,
  key: string,
  text: string,
  writePortableInterests?: WritePortableInterests,
  intimate?: PortableIntimate,
  home?: AssistantHome,
): Promise<McpReply | null> {
  if (!key || key.length > 200) return null;
  const ok = await call<boolean>(rpc, "assistant_key_ok", { p_key: key });
  if (!ok) return null;
  const choices = await call<AppChoices>(rpc, "app_choices", {}).catch((e: unknown) => {
    if (e instanceof ProtocolError && e.code === "function_missing") return undefined;
    throw e;
  });
  return mcpHandle("POST", null, text, {
    call: keyCaller(rpc, key, writePortableInterests, intimate, choices?.open_to, home),
    ...(choices ? { offered: choices.open_to } : {}),
  });
}
