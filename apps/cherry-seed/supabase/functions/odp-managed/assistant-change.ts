// What a member's assistant changes in the words of the profile, and hiding and showing it (operation
// "assistant-change"). The database checks the key, the permission and the values, and keeps the log. The
// record in the member's account gets the same values: every refresh writes the record over the database,
// so a change that is only here is gone within half an hour.
import type { SupabaseClient } from "@supabase/supabase-js";
import { isOwnListing } from "../_shared/app-origin.ts";
import { ownOrigin } from "../_shared/origins.ts";
import { LISTING_COLLECTION, PROFILE_COLLECTION } from "../_shared/owner-spaces.ts";
import { appName } from "../_shared/settings.ts";
import {
  AssistantRefusal,
  householdValues,
  listingValues,
  personValues,
  stableMemberKey,
  withValues,
  type Value,
} from "./assistant-home.ts";
import type { OwnerLink } from "./migrate-owner.ts";

/** The database functions an assistant may reach this way, and the values each takes. */
const TAKES = {
  edit_listing: ["p_listing_id", "p_listing"],
  remove_listing: ["p_listing_id"],
  turn_back_on: ["p_listing_id"],
  update_profile: ["p_genders", "p_about", "p_home_base"],
  update_partner: ["p_person_id", "p_name", "p_age", "p_genders"],
} as const;
export type Change = { action: keyof typeof TAKES; values: Value };

/** A listing's fields as an assistant names them, and the columns that hold them. */
const LISTING_COLUMNS = {
  meet: "meet",
  couple_mix: "couple_mix",
  open_to: "open_to",
  where: "places",
  city: "city",
  radius_km: "radius_km",
  other_vr: "other_vr",
  game: "game",
  headline: "headline",
  note: "note",
  boundaries: "boundaries",
  when: "timing",
};
const LISTING_FIELDS = Object.keys(LISTING_COLUMNS);

const object = (value: unknown): Value =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Value) : {};
const pick = (from: Value, names: readonly string[]): Value =>
  Object.fromEntries(
    names.filter((name) => from[name] !== undefined).map((name) => [name, from[name]]),
  );

/** What the assistant asks for: one of the five actions with its own values, and nothing else. */
export function changeAsked(args: Value): Change {
  const action = args.action;
  if (typeof action !== "string" || !Object.hasOwn(TAKES, action))
    throw new AssistantRefusal(400, "bad_input", "Unknown profile change.");
  const named = action as Change["action"];
  return { action: named, values: pick(object(args.values), TAKES[named]) };
}

async function read(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Value | null> {
  const { data, error } = await query;
  if (error) throw error;
  return data as Value | null;
}

const listingRow = (admin: SupabaseClient, id: unknown) =>
  read(
    admin
      .from("listings")
      .select(
        `${Object.values(LISTING_COLUMNS).join()},status,written_by,posted_via,last_confirmed_at`,
      )
      .eq("id", String(id))
      .maybeSingle(),
  );
const asListing = (row: Value): Value =>
  Object.fromEntries(
    Object.entries(LISTING_COLUMNS).map(([field, column]) => [field, row[column]]),
  );

/**
 * Makes the change in the database, as the app's own functions do. An assistant names only the fields of
 * the listing that change: the others come from the listing as it is now, so that two changes at the same
 * time are both kept.
 */
export async function changeInDatabase(
  admin: SupabaseClient,
  key: string,
  { action, values }: Change,
): Promise<unknown> {
  const given = { ...values };
  if (action === "edit_listing") {
    const now = await listingRow(admin, given.p_listing_id);
    const all = {
      ...(now ? asListing(now) : {}),
      ...pick(object(given.p_listing), LISTING_FIELDS),
    };
    given.p_listing = Object.fromEntries(Object.entries(all).filter(([, value]) => value != null));
  }
  const { data, error } = await admin.rpc(action, { ...given, p_key: key });
  if (!error) return data;
  // the database's own refusals carry their code in the hint; anything else is a fault
  if (error.code === "P0001" && error.hint)
    throw new AssistantRefusal(400, error.hint, error.message);
  throw new Error(`The database could not make the change (${error.message})`);
}

/** The member's own records, open for this one change. */
export type Records = {
  read: (collection: string, rkey: string) => Promise<Value | null>;
  write: (collection: string, rkey: string, record: Value) => Promise<void>;
};
type Who = { person_id: string; link: OwnerLink };

const changedElsewhere = () =>
  new AssistantRefusal(
    409,
    "profile_changed",
    `This profile has changed in its own account. Open it in ${appName()} to refresh it, then try again.`,
  );
const listingKey = (link: OwnerLink) => link.listing_uri.split("/").at(-1)!;

/** This app's listing in the member's account, signed as this app signs. Another app's is never changed. */
async function linkedListing(records: Records, link: OwnerLink): Promise<Value> {
  const record = await records.read(LISTING_COLLECTION, listingKey(link));
  if (!record || !isOwnListing(record.createdBy, ownOrigin(), true)) throw changedElsewhere();
  return { ...record, createdBy: ownOrigin() };
}

/** The record of a profile that is hidden here says so too. */
export async function hideRecord(records: Records, link: OwnerLink): Promise<void> {
  const record = await linkedListing(records, link);
  await records.write(
    LISTING_COLLECTION,
    listingKey(link),
    withValues(record, listingValues({ status: "off" }, ["status"])),
  );
}

/**
 * Makes the change in the database and in the member's record. The caller holds the lease on the account,
 * so nobody else writes the record meanwhile. A change that cannot be written there is taken back here.
 */
export async function changeRecord(
  admin: SupabaseClient,
  key: string,
  change: Change,
  who: Who,
  records: Records,
): Promise<unknown> {
  const plan =
    change.action === "update_profile" || change.action === "update_partner"
      ? await personChange(admin, change, who, records)
      : await listingChange(admin, change, who, records);
  const answer = await changeInDatabase(admin, key, change);
  try {
    await plan.write(answer);
  } catch (error) {
    await putBack(admin, plan.rows).catch((failure) =>
      console.error("A change the home refused stays here until the next refresh", failure),
    );
    throw error;
  }
  return answer;
}

/** Rows of the database with the columns an action changes, as they were before it. */
type Rows = { table: string; id: string; was: Value }[];

async function putBack(admin: SupabaseClient, rows: Rows): Promise<void> {
  for (const { table, id, was } of rows) {
    const { error } = await admin.from(table).update(was).eq("id", id);
    if (error) throw error;
  }
}

type Plan = { rows: Rows; write: (answer: unknown) => Promise<void> };

async function listingChange(
  admin: SupabaseClient,
  { action, values }: Change,
  { link }: Who,
  records: Records,
): Promise<Plan> {
  const rkey = listingKey(link);
  const record = await linkedListing(records, link);
  const before = await listingRow(admin, values.p_listing_id);
  const { status, ...words } = before ?? {};
  const was =
    action === "turn_back_on" ? { status, last_confirmed_at: words.last_confirmed_at } : words;
  return {
    rows: before ? [{ table: "listings", id: String(values.p_listing_id), was }] : [],
    write: async (answer) => {
      const now = object(answer);
      const then = asListing(before ?? {});
      const asked = object(values.p_listing);
      const say = (listing: Value, field: string) =>
        JSON.stringify(listingValues(listing, [field]));
      // what the assistant named, and what the database changed with it (no city without "in person")
      const changed =
        action === "turn_back_on"
          ? ["status"]
          : LISTING_FIELDS.filter(
              (field) => asked[field] !== undefined || say(now, field) !== say(then, field),
            );
      if (changed.length)
        await records.write(
          LISTING_COLLECTION,
          rkey,
          withValues(record, listingValues(now, changed)),
        );
    },
  };
}

async function personChange(
  admin: SupabaseClient,
  { action, values }: Change,
  { person_id, link }: Who,
  records: Records,
): Promise<Plan> {
  const id = action === "update_partner" ? String(values.p_person_id) : person_id;
  const named = (fields: string[]) => fields.filter((field) => values[`p_${field}`] != null);
  // one's own name and age come from the login, and update_partner leaves them alone
  const personal = named(id === person_id ? ["genders"] : ["name", "age", "genders"]);
  const shared = action === "update_profile" ? named(["about", "home_base"]) : [];
  const personRow = () =>
    read(
      admin
        .from("people")
        .select("name,age,genders")
        .eq("id", id)
        .eq("household_id", link.household_id)
        .maybeSingle(),
    );
  const householdRow = () =>
    read(
      admin
        .from("households")
        .select("display_name,about,home_base")
        .eq("id", link.household_id)
        .maybeSingle(),
    );
  const [record, member, person, household] = await Promise.all([
    records.read(PROFILE_COLLECTION, "self"),
    read(admin.from("odp_member_links").select("member_key").eq("person_id", id).maybeSingle()),
    personRow(),
    householdRow(),
  ]);
  const memberKey = member?.member_key ?? (await stableMemberKey(id));
  const people = Array.isArray(record?.people) ? (record.people as Value[]) : [];
  const at = people.findIndex((item) => item?.memberKey === memberKey);
  // somebody who is not in this profile is refused by the database, in its own words
  if (!record || !household || (person && at < 0)) throw changedElsewhere();
  return {
    rows: [
      { table: "people", id, was: pick(person ?? {}, personal) },
      {
        table: "households",
        id: link.household_id,
        was: pick(household, personal.includes("name") ? ["display_name"] : shared),
      },
    ].filter(({ was }) => Object.keys(was).length),
    write: async () => {
      if (!personal.length && !shared.length) return;
      // the values as the database keeps them: trimmed, and in its own words
      const [personNow, householdNow] = await Promise.all([personRow(), householdRow()]);
      if (!personNow || !householdNow) throw new Error("The change could not be read back");
      const next = people.map((item, index) =>
        index === at ? withValues(item, personValues(personNow, personal)) : item,
      );
      await records.write(PROFILE_COLLECTION, "self", {
        ...withValues(record, householdValues(householdNow, shared)),
        people: next,
        ...(personal.includes("name") ? { displayName: joined(next) } : {}),
      });
    },
  };
}

/** The profile's name is made of the names in it, as the database and the app make it. */
function joined(people: Value[]): string {
  const names = people.map(({ name }) => (typeof name === "string" ? name : ""));
  const all =
    names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  return all.slice(0, 160);
}
