import { db } from "@/lib/cherishly/client";
import { plainText } from "@/lib/plain";

export type ProfileSharing = {
  mode: "cherishly-only" | "selected" | "all";
  appIds: string[];
};

export type ConnectedApp = { id: string; name: string };

type SharingResult =
  | { ok: true; sharing: ProfileSharing; apps: ConnectedApp[] }
  | { ok: false; ownAccount: true }
  | { ok: false; error: string; ownAccount?: false };

const modes: ReadonlySet<ProfileSharing["mode"]> = new Set(["cherishly-only", "selected", "all"]);

function isSharing(value: unknown): value is ProfileSharing {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ProfileSharing>;
  return (
    item.mode !== undefined && modes.has(item.mode) &&
    Array.isArray(item.appIds) && item.appIds.every((id) => typeof id === "string")
  );
}

function isApp(value: unknown): value is ConnectedApp {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ConnectedApp>;
  return typeof item.id === "string" && typeof item.name === "string";
}

async function requestSharing(sharing?: ProfileSharing): Promise<SharingResult> {
  const fallback = sharing
    ? "Could not save where your profile appears. Try again."
    : "Could not load where your profile appears. Try again.";
  try {
    const { data, error } = await db().functions.invoke("odp-managed", {
      body: sharing
        ? { operation: "set-profile-sharing", mode: sharing.mode, appIds: sharing.appIds }
        : { operation: "profile-sharing" },
    });
    if (error?.context instanceof Response) {
      const body = (await error.context.json().catch(() => null)) as {
        code?: unknown;
        error?: unknown;
      } | null;
      if (
        error.context.status === 409 &&
        (body?.code === "own_account" || body?.code === "own_password")
      ) {
        return { ok: false, ownAccount: true };
      }
      if (typeof body?.error === "string") return { ok: false, error: plainText(body.error) };
    }
    if (error || !data?.ok || !isSharing(data.sharing) || !Array.isArray(data.apps) || !data.apps.every(isApp)) {
      return { ok: false, error: fallback };
    }
    return { ok: true, sharing: data.sharing, apps: data.apps };
  } catch {
    return { ok: false, error: fallback };
  }
}

export function readProfileSharing(): Promise<SharingResult> {
  return requestSharing();
}

export function saveProfileSharing(sharing: ProfileSharing): Promise<SharingResult> {
  return requestSharing(sharing);
}
