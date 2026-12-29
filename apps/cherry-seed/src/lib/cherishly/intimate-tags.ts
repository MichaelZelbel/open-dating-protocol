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

/**
 * An open page reads the board every five seconds. Each question here makes the server open the member's
 * account at its home, and the accounts of the people it is about, while the answers rarely change. So an
 * answer is kept for five minutes. A save, a new match and another login ask anew at once, and somebody
 * new on the board is asked about alone.
 */
const KEEP_MS = 5 * 60_000;
const AGAIN_AFTER_FAILURE_MS = 30_000;
type Kept = {
  /** whose answers these are, with the matches they had */
  of: string;
  until: number;
  settings: Promise<SettingsResult>;
  tags: Map<string, Promise<string[]>>;
};
let kept: Kept | null = null;

/** Signing out: whoever signs in next, the same member too, gets answers of their own. */
export function forgetIntimateTags(): void {
  kept = null;
}

/** Asked when the member opens them, so always asked. */
export async function myIntimateTags(): Promise<SettingsResult> {
  const result = await requestSettings();
  if (result.ok) kept = null;
  return result;
}
export async function saveIntimateTags(settings: IntimateTagSettings): Promise<SettingsResult> {
  const result = await requestSettings(settings);
  kept = null; // also after a failure: it may have been saved all the same
  return result;
}

function keptFor(of: string): Kept {
  if (kept?.of === of && kept.until > Date.now()) return kept;
  const fresh: Kept = {
    of,
    until: Date.now() + KEEP_MS,
    settings: requestSettings(undefined, 8_000),
    tags: new Map(),
  };
  kept = fresh;
  void fresh.settings.then((answer) => {
    if (answer.ok) return;
    // a dating account of the member's own has none here, whenever it is asked
    const never = answer.code === "own_account" || answer.code === "own_password";
    fresh.until = never ? Infinity : Date.now() + AGAIN_AFTER_FAILURE_MS;
  });
  return fresh;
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

/** The tags of these people that the member may see; null when nobody answered. */
async function readTagBatch(personIds: string[]): Promise<Map<string, string[]> | null> {
  try {
    const { data, error } = await db().functions.invoke("odp-managed", {
      timeout: 8_000,
      body: { operation: "intimate-view", personIds },
    });
    if (error || data?.ok !== true || !data.tagsByPerson || typeof data.tagsByPerson !== "object")
      return null;
    return new Map(
      personIds.map((id) => [
        id,
        Object.hasOwn(data.tagsByPerson, id) ? intimateIds(data.tagsByPerson[id]) : [],
      ]),
    );
  } catch {
    return null;
  }
}

function askAbout(personIds: string[], from: Kept): void {
  for (let i = 0; i < personIds.length; i += TAG_BATCH_SIZE) {
    const batch = personIds.slice(i, i + TAG_BATCH_SIZE);
    const answer = readTagBatch(batch).then((tags) => {
      if (!tags) from.until = Math.min(from.until, Date.now() + AGAIN_AFTER_FAILURE_MS);
      return tags;
    });
    for (const id of batch)
      from.tags.set(
        id,
        answer.then((tags) => tags?.get(id) ?? []),
      );
  }
}

/** Request optional match details only for real people already admitted to this viewer's board. */
export async function withIntimateTags(state: State, viewerId: string): Promise<State> {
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
  const matches = (state.likes ?? [])
    .filter(
      (like) =>
        like.status === "matched" &&
        [like.from_household_id, like.to_household_id].includes(own.id),
    )
    .map((like) => like.id)
    .sort();
  const known = keptFor(JSON.stringify([viewerId, own.id, matches]));
  const ownSettings = await known.settings;
  if (!ownSettings.ok) return state;
  const appId = await fetchAppId(); // already known: reading the settings needed it

  const { tags, show, visibility, appIds } = ownSettings.settings;
  const all = new Map<string, string[]>();
  if (tags.length) all.set(viewerId, tags);
  if (show && tags.length && visibility !== "nobody" && appIds.includes(appId)) {
    askAbout(
      peers.filter((id) => !known.tags.has(id)),
      known,
    );
    for (const id of peers) {
      const theirs = (await known.tags.get(id)) ?? [];
      if (theirs.length) all.set(id, theirs);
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
