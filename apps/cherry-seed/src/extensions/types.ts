import type { SupabaseClient } from "@supabase/supabase-js";
import type { LinkProps } from "@tanstack/react-router";
import type { ComponentType } from "react";
import type { Rpc } from "@/lib/cherishly/rpc";
import type { Tool } from "@/protocol/mcp";
import type { Household } from "@/protocol/types";

/** A link the extension adds to the main navigation, in the menu and in the bar. */
export type NavLink = {
  to: NonNullable<LinkProps["to"]>;
  label: string;
  /** shown in the menu, before "The protocol" */
  inMenu?: boolean;
  /** shown in the bar while signed out */
  inBarSignedOut?: boolean;
};

export type AssistantTool = {
  tool: Tool;
  /** runs for a personal assistant address; the demo door never gets here */
  run: (rpc: Rpc, key: string) => Promise<unknown>;
};

/**
 * What a part that is not in every build adds to the shared app. A file named
 * `src/closed/<part>/<name>.extension.ts(x)` default-exports one; every field is optional, and
 * the app works the same with none (see registry.ts).
 */
export type Extension = {
  nav?: NavLink[];
  /** links in the footer, after Terms */
  footerLinks?: NavLink[];
  /** pages that load nothing about the visitor, so the bar offers Sign in at once */
  quietPath?: (pathname: string) => boolean;
  /** sections of the front page, between "Every kind of together" and the steps */
  frontSections?: ComponentType[];
  /** sections of the account page */
  accountSections?: ComponentType[];
  /** extra marks on a profile page */
  profileBadges?: ComponentType<{ household: Household }>[];
  /** called after the app saved or reported something; never awaited, its failure is ignored */
  afterSave?: () => unknown;
  /** the same for the assistant door, which waits for it a short time */
  afterSaveForKey?: (client: SupabaseClient, key: string) => Promise<unknown>;
  assistantTools?: AssistantTool[];
  /** extra keys of the assistant's whoami answer */
  whoamiExtras?: (rpc: Rpc, key: string) => Promise<Record<string, unknown>>;
};
