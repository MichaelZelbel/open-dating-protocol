// Where the shared app meets the parts that are not in every build. Whatever `src/closed/` holds as
// `*.extension.ts(x)` is found here at build time; with none, every accessor is empty and the app
// shows exactly what it shows without those parts.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ComponentType } from "react";
import type { Household } from "@/protocol/types";
import type { Rpc } from "@/lib/cherishly/rpc";
import type { AssistantTool, Extension, NavLink } from "./types";

const found = import.meta.glob<Extension>("../closed/**/*.extension.{ts,tsx}", {
  eager: true,
  import: "default",
});

const extensions: Extension[] = Object.keys(found)
  .sort()
  .map((path) => found[path]!);

export const navLinks = (): NavLink[] => extensions.flatMap((e) => e.nav ?? []);

export const footerLinks = (): NavLink[] => extensions.flatMap((e) => e.footerLinks ?? []);

export const isQuietPath = (pathname: string): boolean =>
  extensions.some((e) => e.quietPath?.(pathname));

export const frontSections = (): ComponentType[] =>
  extensions.flatMap((e) => e.frontSections ?? []);

export const accountSections = (): ComponentType[] =>
  extensions.flatMap((e) => e.accountSections ?? []);

export const profileBadges = (): ComponentType<{ household: Household }>[] =>
  extensions.flatMap((e) => e.profileBadges ?? []);

/** Never throws and is not waited for: saving must not depend on it. */
export function runAfterSave(): void {
  for (const e of extensions) {
    try {
      void Promise.resolve(e.afterSave?.()).catch(() => {});
    } catch {
      // a part's failure never reaches the member
    }
  }
}

/** Waits for every part; a failure is the caller's to report. */
export async function runAfterSaveForKey(client: SupabaseClient, key: string): Promise<void> {
  await Promise.all(extensions.map((e) => e.afterSaveForKey?.(client, key)));
}

export const extensionTools = (): AssistantTool[] =>
  extensions.flatMap((e) => e.assistantTools ?? []);

export async function whoamiExtras(rpc: Rpc, key: string): Promise<Record<string, unknown>> {
  const all = await Promise.all(extensions.map((e) => e.whoamiExtras?.(rpc, key)));
  return Object.assign({}, ...all);
}
