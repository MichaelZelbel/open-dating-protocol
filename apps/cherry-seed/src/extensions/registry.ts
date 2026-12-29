// Where the shared app meets the parts that are not in every build. Whatever `src/closed/` holds as
// `*.extension.ts(x)` is found here at build time; with none, every accessor is empty and the app
// shows exactly what it shows without those parts.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ComponentType, ReactNode } from "react";
import type { Household } from "@/protocol/types";
import type { Rpc } from "@/lib/cherishly/rpc";
import type {
  AssistantTool,
  Extension,
  Forward,
  NavLink,
  NoProfileProps,
  SignInMode,
  SignInNotes,
  ProfileGateProps,
  StoredEntry,
} from "./types";

const found = import.meta.glob<Extension>("../closed/**/*.extension.{ts,tsx}", {
  eager: true,
  import: "default",
});

const extensions: Extension[] = Object.keys(found)
  .sort()
  .map((path) => found[path]!);

export const navLinks = (): NavLink[] => extensions.flatMap((e) => e.nav ?? []);

/** The link that takes the place of "Create your profile" for a visitor who is signed out, if a part has one. */
export const createProfileReplacement = (): NavLink | undefined =>
  navLinks().find((n) => n.replacesCreateProfile);

/**
 * Whether the service is open for everyone, as a hook: null while unknown, and always null in a
 * build without a part that knows. The part is chosen once, when this file loads, so the hook is
 * the same one on every render.
 */
export const useOpeningState: () => boolean | null =
  extensions.find((e) => e.useOpening)?.useOpening ?? (() => null);

export const menuItems = (): ComponentType<{ close: () => void }>[] =>
  extensions.flatMap((e) => e.menuItems ?? []);

export const footerLinks = (): NavLink[] => extensions.flatMap((e) => e.footerLinks ?? []);

export const isQuietPath = (pathname: string): boolean =>
  extensions.some((e) => e.quietPath?.(pathname));

export const frontSections = (): ComponentType[] =>
  extensions.flatMap((e) => e.frontSections ?? []);

export const frontClosingSections = (): ComponentType[] =>
  extensions.flatMap((e) => e.frontClosingSections ?? []);

export const accountSections = (): ComponentType[] =>
  extensions.flatMap((e) => e.accountSections ?? []);

export const everywhere = (): ComponentType[] => extensions.flatMap((e) => e.everywhere ?? []);

/** The rows of the cookie policy: the app's own, and what the parts of this build keep in the browser. */
export const storedEntries = (own: StoredEntry[]): StoredEntry[] => [
  ...new Map(
    [...own, ...extensions.flatMap((e) => e.stored ?? [])].map((r) => [r.name, r]),
  ).values(),
];

/** What the parts add to the user data of a new account (see Extension.signUpData). Never throws. */
export function signUpData(): Record<string, string> {
  const data: Record<string, string> = {};
  for (const e of extensions) {
    try {
      Object.assign(data, e.signUpData?.());
    } catch {
      // a part's failure never stops a sign-up
    }
  }
  return data;
}

export const signInButtons = (): ComponentType<{ next: string }>[] =>
  extensions.flatMap((e) => e.signInButtons ?? []);

export const connectChoices = (): ComponentType<{
  go: (to: { known: string }) => void;
  busy: boolean;
}>[] => extensions.flatMap((e) => e.connectChoices ?? []);

/** The first part's words beside the sign-in form, or null when no part has any (the page's own). */
export function signInNotes(
  next: string | undefined,
  mode: SignInMode,
  open: boolean | null = null,
): SignInNotes | null {
  for (const e of extensions) {
    const notes = e.signInNotes?.(next, mode, open);
    if (notes) return notes;
  }
  return null;
}

/** The first part's header for Browse (signed out, or signed in without a profile), if a part has one. */
export const browseIntro = (): ComponentType<{ signedIn: boolean }> | undefined =>
  extensions.find((e) => e.browseIntro)?.browseIntro;

/** The first part's wrapper for the places that offer "Create your profile", if a part has one. */
export const noProfileGate = (): ComponentType<NoProfileProps> | undefined =>
  extensions.find((e) => e.noProfile)?.noProfile;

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

export const profileGates = (): ComponentType<ProfileGateProps>[] =>
  extensions.flatMap((e) => (e.profileGate ? [e.profileGate] : []));

export const extensionTools = (): AssistantTool[] =>
  extensions.flatMap((e) => e.assistantTools ?? []);

export async function whoamiExtras(rpc: Rpc, key: string): Promise<Record<string, unknown>> {
  const all = await Promise.all(extensions.map((e) => e.whoamiExtras?.(rpc, key)));
  return Object.assign({}, ...all);
}

/** The second sites the parts serve (see Extension.site). */
export const sites = (): NonNullable<Extension["site"]>[] =>
  extensions.flatMap((e) => (e.site ? [e.site] : []));

/** The second site whose pages this is, if any. */
export const siteOf = (pathname: string): NonNullable<Extension["site"]> | undefined =>
  sites().find((s) => s.paths(pathname));

const siteAddressAt = (host: string) => {
  const h = host.toLowerCase();
  return sites().find((s) => s.address?.host === h)?.address;
};

/** The own name of the second site served on this host (as typed), if one is. */
export const siteNameAt = (host: string): string | undefined => siteAddressAt(host)?.name;

/** Whether a second site has this host (as typed) for its own (Extension.site.address). */
export const isSiteHost = (host: string): boolean => siteAddressAt(host) !== undefined;

/**
 * The app's page for a path typed on a second site's own host (Extension.site.address), or null
 * when it is the page of that same path, as on every other host. Never throws.
 */
export function sitePage(url: URL): string | null {
  try {
    return siteAddressAt(url.hostname)?.pageOf(url.pathname) ?? null;
  } catch {
    return null;
  }
}

/**
 * What a second site's own host shows for one of the app's pages (a path, or a whole address on
 * another host), or null when it shows the page's own path, as every other host does. Never throws.
 */
export function siteAddress(url: URL): string | null {
  try {
    return siteAddressAt(url.hostname)?.addressOf(url.pathname) ?? null;
  } catch {
    return null;
  }
}

/** The first part's forward for this address, or null when every part serves it. */
export function forwardFor(url: URL): Forward | null {
  for (const e of extensions) {
    try {
      const forward = e.forward?.(url);
      if (forward) return forward;
    } catch {
      // a part's mistake never stops a page from being served
    }
  }
  return null;
}

/** The own assistant door of a part for this address (as typed), or undefined: the member door answers. */
export const ownDoorFor = (host: string | undefined) =>
  host === undefined
    ? undefined
    : extensions.find((e) => e.ownDoor?.host === host.toLowerCase())?.ownDoor;

/** The own assistant door of the first part that has one (answered at /together/mcp on any address). */
export const anyOwnDoor = () => extensions.find((e) => e.ownDoor)?.ownDoor;
