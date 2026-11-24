import { db } from "@/lib/cherishly/client";
import { plainText } from "@/lib/plain";

/** A place a profile can be kept. Only the plain name ever reaches a member. */
export type Place = { id: string; name: string };
export type ProfileHomes = {
  managed: boolean;
  primary: Place;
  backup: { enabled: boolean; home: Place | null; active: boolean; lastCopiedAt: string | null };
  options: Place[];
};
type Result = { ok: true; homes: ProfileHomes } | { ok: false; error: string };

function isPlace(value: unknown): value is Place {
  const item = value as Partial<Place> | null;
  return typeof item?.id === "string" && typeof item.name === "string";
}

function isHomes(value: unknown): value is ProfileHomes {
  const item = value as Partial<ProfileHomes> | null;
  return typeof item?.managed === "boolean" && isPlace(item.primary) &&
    typeof item.backup?.enabled === "boolean" && typeof item.backup.active === "boolean" &&
    (item.backup.home === null || isPlace(item.backup.home)) &&
    (item.backup.lastCopiedAt === null || typeof item.backup.lastCopiedAt === "string") &&
    Array.isArray(item.options) && item.options.every(isPlace);
}

async function request(body: Record<string, unknown>, fallback: string): Promise<Result> {
  try {
    const { data, error } = await db().functions.invoke("odp-managed", { body });
    if (error?.context instanceof Response) {
      const reply = await error.context.json().catch(() => null) as { error?: unknown } | null;
      if (typeof reply?.error === "string") return { ok: false, error: plainText(reply.error) };
    }
    if (error || !data?.ok || !isHomes(data)) return { ok: false, error: fallback };
    return { ok: true, homes: data };
  } catch {
    return { ok: false, error: fallback };
  }
}

export function readProfileHomes(): Promise<Result> {
  return request({ operation: "home-settings" }, "Could not load where your profile is kept. Try again.");
}

/** Switch the backup on or off, or pick another backup place. */
export function saveBackup(change: { enabled?: boolean; backupHome?: string }): Promise<Result> {
  return request({ operation: "set-backup", ...change }, "Could not save that change. Try again.");
}
