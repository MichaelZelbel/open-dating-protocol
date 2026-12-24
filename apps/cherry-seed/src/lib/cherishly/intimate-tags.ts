import { plainText } from "@/lib/plain";
import { fetchAppId } from "@/lib/open-dating/app-id";
import type { ConnectedApp } from "@/lib/open-dating/profile-sharing";
import { tagById } from "@/protocol/tags";
import type { State } from "@/protocol/types";
import { db } from "./client";

export type IntimateTagSettings = {
  tags: string[];
  show: boolean;
  visibility: "nobody" | "matches" | "reciprocal";
  appIds: string[];
};

type SettingsResult =
  | { ok: true; settings: IntimateTagSettings; apps: ConnectedApp[] }
  | { ok: false; code: string; error: string };

const APP_ID = /^[a-z][a-z0-9-]{0,63}$/;
const PERSON_ID = /^[A-Za-z0-9_-]{1,96}$/;
const TAG_BATCH_SIZE = 12;

function intimateIds(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (id): id is string => typeof id === "string" && tagById(id)?.intimate === true,
          ),
        ),
      ]
    : [];
}

function availableApps(value: unknown, appId: string): ConnectedApp[] | null {
  if (!Array.isArray(value)) return null;
  const apps = new Map<string, ConnectedApp>();
  for (const item of value) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !APP_ID.test(item.id) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 100 ||
      apps.has(item.id)
    )
      return null;
    apps.set(item.id, { id: item.id, name: plainText(item.name) });
  }
  return apps.has(appId) ? [...apps.values()] : null;
}

export function scopeIntimateSettings(
  settings: IntimateTagSettings,
  apps: ConnectedApp[],
  appId: string,
): IntimateTagSettings {
  const allowed = new Set(apps.map(({ id }) => id));
  const appIds = settings.appIds.filter(
    (id) =>
      allowed.has(id) &&
      (settings.visibility === "matches" || (settings.visibility === "reciprocal" && id === appId)),
  );
  return { ...settings, appIds };
}

async function requestSettings(
  settings?: IntimateTagSettings,
  timeout?: number,
): Promise<SettingsResult> {
  const fallback = {
    ok: false as const,
    code: "intimate_settings",
    error: settings
      ? "Could not save your intimate settings. Try again."
      : "Could not load your intimate settings. Try again.",
  };
  try {
    const { data, error } = await db().functions.invoke("odp-managed", {
      body: settings
        ? { operation: "save-intimate-settings", settings }
        : { operation: "intimate-settings" },
      ...(timeout ? { timeout } : {}),
    });
    if (error?.context instanceof Response) {
      const refused = (await error.context.json().catch(() => null)) as {
        code?: unknown;
        error?: unknown;
      } | null;
      if (typeof refused?.error === "string")
        return {
          ...fallback,
          code: typeof refused.code === "string" ? refused.code : fallback.code,
          error: plainText(refused.error),
        };
    }
    // a member with a dating account of their own has none here, and is told so when they open them
    if (
      !error &&
      data?.ok === false &&
      typeof data.code === "string" &&
      typeof data.error === "string"
    )
      return { ok: false, code: data.code, error: plainText(data.error) };
    if (error || data?.ok !== true) return fallback;
    const current = data.settings as Partial<IntimateTagSettings> | undefined;
    const appId = await fetchAppId();
    const apps = availableApps(data.apps, appId);
    if (
      !apps ||
      !current ||
      !Array.isArray(current.tags) ||
      typeof current.show !== "boolean" ||
      (current.visibility !== "nobody" &&
        current.visibility !== "matches" &&
        current.visibility !== "reciprocal") ||
      !Array.isArray(current.appIds) ||
      !current.appIds.every((id) => typeof id === "string" && APP_ID.test(id))
    )
      return fallback;
    return {
      ok: true,
      apps,
      settings: scopeIntimateSettings(
        {
          tags: intimateIds(current.tags),
          show: current.show,
          visibility: current.visibility,
          appIds: [...new Set(current.appIds)],
        },
        apps,
        appId,
      ),
    };
  } catch {
    return fallback;
  }
}

/** The member whose own dating account was found to have none, so that not every page asks again. */
let noneHere: string | null = null;

/** Asked when the member opens them, so always asked. */
export async function myIntimateTags(): Promise<SettingsResult> {
  const result = await requestSettings();
  if (result.ok) noneHere = null;
  return result;
}
export function saveIntimateTags(settings: IntimateTagSettings): Promise<SettingsResult> {
  return requestSettings(settings);
}

/** Never render sensitive fields from the ordinary profile projection, including staged/old data. */
export function withoutIntimateTags(state: State): State {
  return {
    ...state,
    households: state.households.map((household) => ({
      ...household,
      people: household.people.map(({ intimate_tags: _privateTags, ...person }) => person),
    })),
  };
}

async function readTagBatch(personIds: string[]): Promise<[string, string[]][]> {
  try {
    const { data, error } = await db().functions.invoke("odp-managed", {
      timeout: 8_000,
      body: { operation: "intimate-view", personIds },
    });
    if (error || data?.ok !== true || !data.tagsByPerson || typeof data.tagsByPerson !== "object")
      return [];
    return personIds.flatMap((id) => {
      const tags = Object.hasOwn(data.tagsByPerson, id) ? intimateIds(data.tagsByPerson[id]) : [];
      return tags.length ? [[id, tags]] : [];
    });
  } catch {
    return [];
  }
}

/** Request optional match details only for real people already admitted to this viewer's board. */
export async function withIntimateTags(state: State, viewerId: string): Promise<State> {
  if (noneHere === viewerId) return state;
  const own = state.households.find(
    (household) =>
      !household.example &&
      !household.sample &&
      household.people.some((person) => person.id === viewerId),
  );
  if (!own) return state;
  const peers = [
    ...new Set(
      state.households.flatMap((household) =>
        household.example || household.sample || household.id === own.id
          ? []
          : household.people
              .map(({ id }) => id)
              .filter((id) => id !== viewerId && PERSON_ID.test(id)),
      ),
    ),
  ];
  const ownSettings = await requestSettings(undefined, 8_000);
  if (!ownSettings.ok) {
    if (["own_account", "own_password"].includes(ownSettings.code)) noneHere = viewerId;
    return state;
  }
  const appId = await fetchAppId(); // already known: reading the settings needed it

  const { tags, show, visibility, appIds } = ownSettings.settings;
  const all = new Map<string, string[]>();
  if (tags.length) all.set(viewerId, tags);
  if (show && tags.length && visibility !== "nobody" && appIds.includes(appId)) {
    const batches = Array.from({ length: Math.ceil(peers.length / TAG_BATCH_SIZE) }, (_, i) =>
      peers.slice(i * TAG_BATCH_SIZE, (i + 1) * TAG_BATCH_SIZE),
    );
    for (const entries of await Promise.all(batches.map(readTagBatch))) {
      for (const [id, tags] of entries) all.set(id, tags);
    }
  }
  return {
    ...state,
    households: state.households.map((household) => ({
      ...household,
      people: household.people.map((person) => {
        const intimate_tags =
          household.example || household.sample ? undefined : all.get(person.id);
        return intimate_tags ? { ...person, intimate_tags } : person;
      }),
    })),
  };
}
