// What the app (the people door) asks of its database, from the browser, as the signed-in person.
// Sign-up and sign-in are Supabase Auth; everything else is a Postgres function that checks the
// protocol's rules itself (rpc.ts). Every answer is { ok: true, ... } or a refusal in plain words.
import { appName, PROVIDER_LABEL, type SignInProvider } from "@/config/settings";
import { plainText } from "@/lib/plain";
import {
  LAB_ENABLED,
  OwnerSpaceRequired,
  requireOwnerSpace,
  restoreSpace,
} from "@/lib/open-dating/auth";
import {
  assertPortableOwner,
  bindPortableProfile,
  overlayOwnSpaceProfile,
  savePortableProfile,
  validTiming,
} from "@/lib/open-dating/bridge";
import { ProfileInterestsChanged } from "@/lib/open-dating/space";
import { withSampleMedia } from "@/lib/open-dating/sample-media";
import { readOwnerMedia } from "@/lib/open-dating/owner-media";
import type { Action, HouseholdInputData, LightInputData } from "@/protocol/actions";
import { ProtocolError } from "@/protocol/rules";
import type { AppChoices, ConversationView, Light, MessageView, State } from "@/protocol/types";
import { runAfterSave } from "@/extensions/registry";
import { TERMS_VERSION } from "@/lib/legal";
import { db } from "./client";
import { withIntimateTags, withoutIntimateTags } from "./intimate-tags";
import { actionToRpc, call, type Rpc } from "./rpc";

export { myIntimateTags, saveIntimateTags, type IntimateTagSettings } from "./intimate-tags";

/** What the browser may know about the signed-in person. */
export type Me = {
  person_id: string;
  name: string;
  email: string;
  age: number;
  /** false until the person has given their name, age and consent (they signed in with a code) */
  finished: boolean;
  household_id: string | null;
  has_assistant_key: boolean;
  /** emails about knocks, open doors and messages */
  email_notifications: boolean;
  /** unread chat messages, all conversations together */
  unread: number;
  /** Only for the owner of a profile that is hidden while it is looked at. */
  held?: { at: string; reason: string; closed: boolean };
};

export type Fail = { ok: false; code: string; error: string };
export type Done<T = object> = ({ ok: true } & T) | Fail;

const fail = (code: string, error: string): Fail => ({ ok: false, code, error: plainText(error) });
const NETWORK = fail(
  "network",
  `${appName()} could not reach its server. Check your connection and try again.`,
);
const spacePortraits = new Map<string, string>();
const ownerPortraits = new Map<string, Promise<string>>();
let lastSpaceIndexSync = 0;
let lastSpaceIndexDid = "";
export function invalidateSpaceIndex(): void {
  lastSpaceIndexSync = 0;
}

const rpc: Rpc = async (fn, args) => {
  const { data, error } = await db().rpc(fn, args);
  return { data, error };
};

// Runs a call; a protocol refusal becomes a Fail, anything else (the network) too.
async function attempt<T>(fn: () => Promise<T>): Promise<Done<{ value: T }>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof ProtocolError) return fail(e.code, e.message);
    console.error(e);
    return NETWORK;
  }
}

function origin(): string {
  return typeof window === "undefined" ? "https://cherishly.love" : window.location.origin;
}

// ---- reading -----------------------------------------------------------------------------------

const adoptedFor = new Set<string>();
/** Kept demo only: asks the server to make the signed-in member the owner of the profile the home projected here. */
export async function adoptProjectedProfileOnce(): Promise<boolean> {
  try {
    const { data: userData } = await db().auth.getUser();
    const userId = userData.user?.id;
    if (!userId || adoptedFor.has(userId)) return false;
    const { data, error } = await db().functions.invoke("odp-managed", { body: { operation: "adopt-projected-profile" } });
    if (error || data?.ok !== true) return false;
    adoptedFor.add(userId);
    return true;
  } catch { return false; }
}

export async function loadStreet(
  onEarly?: (state: State, me: Me | null, profilesReady: boolean) => void,
): Promise<Done<{ state: State; me: Me | null }>> {
  type OdpLink = {
    household_id: string;
    did: string;
    profile_uri: string;
    listing_uri: string;
    space_uri?: string | null;
    cover_revision?: string | null;
    cover_kind?: PictureKind | null;
    imported?: boolean;
  };
  type Street = {
    state: State;
    me: Me | null;
    odp_links?: OdpLink[];
    odp_member_keys?: { household_id: string; person_id: string; member_key: string }[];
    odp_sample_ids?: string[] };
  const readStreet = () => attempt(async () => {
    const [street, choices] = await Promise.all([
      call<Street>(rpc, "street_view", {}),
      // A database that predates app_choices offers today's choices: no choices on the state.
      call<AppChoices>(rpc, "app_choices", {}).catch((e: unknown) => {
        if (e instanceof ProtocolError && e.code === "function_missing") return undefined;
        throw e;
      }),
    ]);
    const state: State = { ...withoutIntimateTags(street.state), ...(choices ? { choices } : {}) };
    return { ...street, state };
  });
  // Without a Space connection of their own, visitors see only server-allowlisted fictional
  // samples. Their profile words come from Space; the original demo portraits are bundled art.
  const sampleOnly = (street: Street): State => {
    const ids = new Set(street.odp_sample_ids ?? []);
    const households = withSampleMedia(
      street.state.households
        .filter((h) => h.example && ids.has(h.id))
        .map(({ odp_did: _unread, ...h }) => ({
          ...h,
          sample: true,
          verified: false,
          picture: "",
          picture_kind: "none" as const,
          people: h.people.map((p) => ({ ...p, verified: false })),
        })),
    );
    const visible = new Set(households.map((h) => h.id));
    return {
      ...street.state,
      households,
      lights: street.state.lights.filter(
        (l) => visible.has(l.household_id) && l.status === "on" && validTiming(l.when),
      ),
      knocks: [],
    };
  };
  let r = await readStreet();
  if (!r.ok) return r;
  // Kept demo only: a member whose sign-in the demo copied here owns a profile this app only received. The server
  // refuses the adoption unless its lab flag is on, so this does nothing on a real deployment.
  if (LAB_ENABLED && r.value.me) {
    const adopted = await adoptProjectedProfileOnce();
    if (adopted) {
      const again = await readStreet();
      if (again.ok) r = again;
    }
  }
  // The database holds the latest projection of the owner's Space profile. Show that profile as
  // soon as the first, short RPC returns; the slower Space verification and other profiles follow.
  // Keep real strangers out of this first paint until their own records have been checked.
  if (onEarly) {
    const preview = sampleOnly(r.value);
    const ownId = r.value.me?.household_id;
    const own = r.value.state.households.find((h) => h.id === ownId && !h.example);
    onEarly(
      own
        ? {
            ...preview,
            households: [...preview.households, own],
            lights: [
              ...preview.lights,
              ...r.value.state.lights.filter((l) => l.household_id === own.id),
            ],
          }
        : preview,
      r.value.me,
      false,
    );
  }
  if (!r.value.me) return { ok: true, state: sampleOnly(r.value), me: null };
  try {
    const firstSamples = new Set(r.value.odp_sample_ids ?? []);
    const hasLegacyLinks = (r.value.odp_links ?? []).some(
      (item) => !item.space_uri && !firstSamples.has(item.household_id),
    );
    // Already-projected profiles and demo profiles need no owner session in the browser.
    const connection = LAB_ENABLED || hasLegacyLinks ? await restoreSpace() : null;
    const ownId = r.value.me.household_id;
    if (
      connection?.ownerSpace &&
      ownId &&
      (r.value.odp_links ?? []).some((item) => item.household_id === ownId && !item.space_uri)
    ) {
      // Opening the owner session may have moved the live link into the private Space.
      r = await readStreet();
      if (!r.ok) return r;
      if (!r.value.me) throw new Error(`${appName()} account session ended during Space refresh`);
    }
    const { odp_links, odp_sample_ids } = r.value;
    const hasSharedImports = (odp_links ?? []).some(
      (item) => !item.space_uri && !(odp_sample_ids ?? []).includes(item.household_id),
    );
    if (
      connection &&
      hasSharedImports &&
      !connection.ownerSpace &&
      !LAB_ENABLED &&
      (connection.did !== lastSpaceIndexDid || Date.now() - lastSpaceIndexSync > 30_000)
    ) {
      const { data, error } = await db().functions.invoke("odp-bind", {
        body: { operation: "sync", delegationToken: await connection.delegationToken() },
      });
      if (error || !data?.ok) throw new Error("Could not refresh the dating Space index");
      lastSpaceIndexSync = Date.now();
      lastSpaceIndexDid = connection.did;
      r = await readStreet();
      if (!r.ok) return r;
      if (!r.value.me) throw new Error(`${appName()} account session ended during Space refresh`);
    }
    const { me } = r.value;
    const links = r.value.odp_links ?? [];
    const samples = new Set(r.value.odp_sample_ids ?? []);
    let state = r.value.state;
    const valid = new Set<string>();
    const owned = new Map(
      links
        .filter((link) => link.space_uri && !samples.has(link.household_id))
        .map((link) => [link.household_id, link]),
    );
    state = {
      ...state,
      households: await Promise.all(
        state.households.map(async (household) => {
          const linked = owned.get(household.id);
          if (!linked?.space_uri) return household;
          valid.add(household.id);
          let picture = "";
          if (linked.cover_revision) {
            const key = `${me.person_id}:${household.id}:${linked.cover_revision}`;
            let request = ownerPortraits.get(key);
            if (!request) {
              request = readOwnerMedia(household.id, "image", 0)
                .then((blob) => (blob ? URL.createObjectURL(blob) : ""))
                .catch(() => "");
              ownerPortraits.set(key, request);
            }
            picture = await request;
            if (!picture) ownerPortraits.delete(key);
          }
          return {
            ...household,
            odp_did: linked.did,
            odp_owner_space: linked.space_uri,
            picture,
            ...(linked.imported ? { odp_imported: true } : {}),
            picture_kind: picture ? (linked.cover_kind ?? "photo") : "none",
          };
        }),
      ),
    };
    const legacy = links.filter((link) => !link.space_uri && !samples.has(link.household_id));
    const reader = connection && legacy.length ? await connection.reader().catch(() => null) : null;
    for (const link of reader ? legacy : []) {
      // The server already checked and projected the operator-held samples. Its allowlist and
      // media read-through are available to every visitor, including a connected member. Reading
      // ten sample Spaces again in this browser delayed every page and could empty Browse.
      const household = state.households.find((h) => h.id === link.household_id);
      if (!household?.people[0] || !reader) continue;
      try {
        const rkey = link.listing_uri.split("/").at(-1) ?? "self";
        const [profile, listing] = await Promise.all([
          reader.getRecord(link.did, "com.opendatingprotocol.profile", "self"),
          reader.getRecord(link.did, "com.opendatingprotocol.listing", rkey),
        ]);
        if (
          !profile ||
          !listing ||
          profile["$type"] !== "com.opendatingprotocol.profile" ||
          listing["$type"] !== "com.opendatingprotocol.listing" ||
          listing["status"] !== "on" ||
          listing["profile"] !== link.profile_uri ||
          listing["createdBy"] !== "https://cherishly.love" ||
          !validTiming(listing["timing"])
        )
          continue;
        const memberKeys = Object.fromEntries(
          (r.value.odp_member_keys ?? [])
            .filter((item) => item.household_id === household.id)
            .map((item) => [item.person_id, item.member_key]),
        );
        state = overlayOwnSpaceProfile(
          state,
          { ...r.value.me, person_id: household.people[0].id },
          profile,
          listing,
          memberKeys,
        );
        let picture = "";
        const first = Array.isArray(profile["images"])
          ? (profile["images"][0] as Record<string, unknown> | undefined)
          : undefined;
        const blob = first?.["image"] as Record<string, unknown> | undefined;
        const ref = blob?.["ref"] as Record<string, unknown> | undefined;
        const cid = typeof ref?.["$link"] === "string" ? ref["$link"] : null;
        if (cid) {
          const key = `${link.did}:${cid}`;
          picture = spacePortraits.get(key) ?? "";
          if (!picture) {
            try {
              picture = URL.createObjectURL(await reader.getBlob(link.did, cid));
              spacePortraits.set(key, picture);
            } catch (error) {
              console.warn("A Space profile picture could not be loaded", error);
            }
          }
        }
        const pictureKind =
          first?.["kind"] === "avatar" || first?.["kind"] === "game-character"
            ? first["kind"] === "game-character"
              ? "game_character"
              : "avatar"
            : "photo";
        state = {
          ...state,
          households: state.households.map((h) =>
            h.id === household.id
              ? {
                  ...h,
                  odp_did: link.did,
                  picture,
                  picture_kind: picture ? pictureKind : "none",
                }
              : h,
          ),
        };
        valid.add(household.id);
      } catch (error) {
        console.warn("A Space profile could not be loaded", error);
      }
    }
    // Keep the owner's own account available for editing/recreation when its Space listing is off.
    if (r.value.me.household_id) valid.add(r.value.me.household_id);
    // Never let a Supabase-only profile, including fictional examples, stand in for Space data.
    // The allowlisted samples use their original bundled portraits on both signed-in and
    // signed-out screens. Real members still require their own verified Space records.
    const sampleState = sampleOnly(r.value);
    state = {
      ...state,
      households: [...state.households.filter((h) => valid.has(h.id)), ...sampleState.households],
      lights: [...state.lights.filter((l) => valid.has(l.household_id)), ...sampleState.lights],
      knocks: state.knocks.filter(
        (k) => valid.has(k.from_household_id) && valid.has(k.to_household_id),
      ),
    };
    // Applicable profiles can appear while their optional, viewer-specific details are checked.
    onEarly?.(state, me, true);
    return { ok: true, state: await withIntimateTags(state, me.person_id), me };
  } catch (error) {
    console.error(error);
    return fail("space_read", "Could not read dating profiles from their Space. Try again.");
  }
}

// ---- acting -----------------------------------------------------------------------------------

export async function runAction(action: Action): Promise<Done> {
  const { fn, args } = actionToRpc(action);
  const r = await attempt(() => call(rpc, fn, args));
  if (r.ok && PROFILE_TEXT_ACTIONS.has(action.type)) runAfterSave();
  return r.ok ? { ok: true } : r;
}

export type FinishInput = {
  household?: HouseholdInputData | undefined;
  light: LightInputData;
  edit_light_id?: string | undefined;
  self_tags?: { tags?: string[] | undefined; interests?: string[] | undefined };
  tag_baseline?: Record<string, { tags: string[]; interests: string[] }>;
};

/** Creates the account's profile, or with `edit_light_id` saves the profile editor, in one call. */
export async function finishWizard(input: FinishInput): Promise<Done<{ light: Light }>> {
  let importedOwnerKey: string | null = null;
  let importedConnection: NonNullable<Awaited<ReturnType<typeof restoreSpace>>> | null = null;
  try {
    const current = await call<{ state: State; me: Me | null }>(rpc, "street_view", {});
    if (!current.me) return fail("space_auth", `Sign in to ${appName()} first.`);
    const connection = await restoreSpace();
    if (!connection)
      return fail(
        "space_auth",
        "Your profile could not be prepared right now. Your answers are saved here. Try again later.",
      );
    requireOwnerSpace(connection);
    const { data: linked, error: linkError } = await db().rpc("my_odp_link");
    if (linkError) throw linkError;
    const existing = await connection.space.getProfile(connection.did);
    if (existing && !linked?.did && !connection.managed) {
      const selectedKey = sessionStorage.getItem(`odp_import_owner:${connection.did}`);
      const people = Array.isArray(existing["people"])
        ? (existing["people"] as Record<string, unknown>[])
        : [];
      if (!selectedKey || !people.some((person) => person["memberKey"] === selectedKey))
        return fail(
          "space_owner",
          "This imported profile needs its owner chosen in profile settings before it can be used here.",
        );
      importedOwnerKey = selectedKey;
      importedConnection = connection;
    } else await savePortableProfile(input, current.me, current.state);
  } catch (error) {
    if (error instanceof OwnerSpaceRequired) return fail("owner_space_required", error.message);
    if (error instanceof ProfileInterestsChanged) return fail("tags_changed", error.message);
    console.error(error);
    return fail(
      "space_write",
      `Your profile could not be saved. ${appName()} was not changed. Try again.`,
    );
  }
  const r = await attempt(() =>
    call<Light>(rpc, "finish_wizard", {
      p_household: input.household ?? null,
      p_light: input.light,
      p_edit_light_id: input.edit_light_id ?? null,
    }),
  );
  if (!r.ok)
    return fail(
      "space_partial",
      importedConnection
        ? "Your profile was left unchanged. Try again."
        : "Your profile was partly saved. Please retry the same save.",
    );
  runAfterSave();
  try {
    if (importedConnection)
      await importedConnection.space.saveListing(importedConnection.did, r.value);
    await bindPortableProfile(importedOwnerKey ?? undefined);
    if (importedConnection) sessionStorage.removeItem(`odp_import_owner:${importedConnection.did}`);
  } catch (error) {
    console.error(error);
    return fail(
      "space_link",
      `Your profile was saved, but ${appName()} could not finish setting it up. Try again.`,
    );
  }
  return { ok: true, light: r.value };
}

// ---- accounts ---------------------------------------------------------------------------------

export type SignUpData = {
  email: string;
  password: string;
  name: string;
  age: number;
  adult: boolean;
  consent: boolean;
};

// Supabase Auth's own messages, in Cherishly's words.
function authFail(
  e: {
    message?: string | undefined;
    status?: number | undefined;
    code?: string | undefined;
  } | null,
): Fail {
  const m = (e?.message ?? "").toLowerCase();
  const code = e?.code ?? "";
  if (code === "invalid_credentials" || m.includes("invalid login"))
    return fail("wrong", "That email and password do not match.");
  if (code === "otp_expired" || code === "otp_disabled" || m.includes("token has expired"))
    return fail("bad_code", "That code is wrong or has expired.");
  if (code === "email_not_confirmed" || m.includes("not confirmed"))
    return fail(
      "email_not_confirmed",
      "Confirm your email first: open the link we sent you. It can take a minute to arrive.",
    );
  if (code === "user_already_exists" || m.includes("already registered"))
    return fail("email_taken", "There is already an account with that email. Sign in instead.");
  if (code === "weak_password" || m.includes("password should"))
    return fail("weak_password", "Choose a longer password: at least 8 characters.");
  if (code === "same_password")
    return fail("same_password", "That is your current password. Choose a new one.");
  if (e?.status === 429 || m.includes("rate limit") || code.includes("rate_limit"))
    return fail(
      "rate_limited",
      "Too many tries in a short time. Wait a few minutes, then try again.",
    );
  if (code === "email_address_invalid" || m.includes("invalid format") || m.includes("is invalid"))
    return fail("bad_email", "That does not look like an email address.");
  if (m.includes("database error"))
    return fail(
      "bad_input",
      `${appName()} could not make this account. Check your name and age, and both ticks.`,
    );
  if (!e?.status) return NETWORK;
  return fail("auth", "That did not work. Try again in a moment.");
}

/**
 * Makes a login. Supabase sends one email to confirm the address; the person is signed in once they
 * open its link. An invite token (from a partner's link) travels with the account and is used at
 * the first sign-in.
 */
export async function signUp(
  d: SignUpData,
  inviteToken?: string,
  extraData?: Record<string, string>,
  captchaToken?: string,
): Promise<Done<{ email: string }>> {
  try {
    const { data, error } = await db().auth.signUp({
      email: d.email.trim().toLowerCase(),
      password: d.password,
      options: {
        emailRedirectTo: `${origin()}/auth/confirm`,
        ...(captchaToken ? { captchaToken } : {}),
        data: {
          name: d.name.trim(),
          age: d.age,
          adult: d.adult,
          consent: d.consent,
          terms: TERMS_VERSION,
          ...(inviteToken ? { invite_token: inviteToken } : {}),
          ...extraData,
        },
      },
    });
    if (error) return authFail(error);
    // An address that already has an account: Supabase answers without saying so, with no identity.
    if (data.user && (data.user.identities ?? []).length === 0)
      return fail("email_taken", "There is already an account with that email. Sign in instead.");
    return { ok: true, email: d.email.trim().toLowerCase() };
  } catch {
    return NETWORK;
  }
}

export async function resendConfirmation(email: string, captchaToken?: string): Promise<Done> {
  try {
    const { error } = await db().auth.resend({
      type: "signup",
      email: email.trim().toLowerCase(),
      options: {
        emailRedirectTo: `${origin()}/auth/confirm`,
        ...(captchaToken ? { captchaToken } : {}),
      },
    });
    return error ? authFail(error) : { ok: true };
  } catch {
    return NETWORK;
  }
}

export async function signIn(
  email: string,
  password: string,
  captchaToken?: string,
): Promise<Done> {
  try {
    const { error } = await db().auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
      ...(captchaToken ? { options: { captchaToken } } : {}),
    });
    return error ? authFail(error) : { ok: true };
  } catch {
    return NETWORK;
  }
}

/** Sends a six-digit code to the address; a new address gets an unfinished account. */
export async function requestSignInCode(email: string, captchaToken?: string): Promise<Done> {
  try {
    const { error } = await db().auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { shouldCreateUser: true, ...(captchaToken ? { captchaToken } : {}) },
    });
    return error ? authFail(error) : { ok: true };
  } catch {
    return NETWORK;
  }
}

/** Signs in with the code from the email; spaces in it are fine. */
export async function verifySignInCode(email: string, code: string): Promise<Done> {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return fail("bad_code", "The code has 6 digits.");
  try {
    const { error } = await db().auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token,
      type: "email",
    });
    if (!error) return { ok: true };
    return error.status === 429
      ? authFail(error)
      : fail("bad_code", "That code is wrong or has expired.");
  } catch {
    return NETWORK;
  }
}

/** Leaves for the provider's own page; it comes back to /signin on this site, with the session or an error. */
export async function signInWithProvider(provider: SignInProvider, next: string): Promise<Done> {
  const back =
    next.startsWith("/") && !next.startsWith("//") ? `?next=${encodeURIComponent(next)}` : "";
  const failed = fail(
    "provider_failed",
    `We could not reach ${PROVIDER_LABEL[provider]} just now. Try again, or use your email.`,
  );
  try {
    const { error } = await db().auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${origin()}/signin${back}` },
    });
    return error ? failed : { ok: true };
  } catch {
    return failed;
  }
}

/** The providers this login is linked to ("email", "google", ...); empty when they cannot be read. */
export async function myIdentities(): Promise<string[]> {
  try {
    const { data, error } = await db().auth.getUserIdentities();
    return error || !data ? [] : data.identities.map((i) => i.provider);
  } catch {
    return [];
  }
}

export type FinishSignUpData = { name: string; age: number; consent: boolean };

/** Gives the details a code sign-in did not bring; the database refuses anything short of an adult's consent. */
export async function finishSignUp(d: FinishSignUpData): Promise<Done> {
  const r = await attempt(() =>
    call(rpc, "finish_sign_up", {
      p_name: d.name.trim(),
      p_age: d.age,
      // giving an age of 18 or more is the confirmation that you are an adult
      p_adult: true,
      p_consent: d.consent,
      p_terms: TERMS_VERSION,
    }),
  );
  return r.ok ? { ok: true } : r;
}

export async function signOut(): Promise<Done> {
  try {
    await db().auth.signOut({ scope: "local" });
    return { ok: true };
  } catch {
    return NETWORK;
  }
}

/** Ends every session of this person, on every device. */
export async function signOutEverywhere(): Promise<Done> {
  try {
    const { error } = await db().auth.signOut({ scope: "global" });
    if (error) await db().auth.signOut({ scope: "local" });
    return { ok: true };
  } catch {
    return NETWORK;
  }
}

export async function requestPasswordReset(email: string, captchaToken?: string): Promise<Done> {
  try {
    const { error } = await db().auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo: `${origin()}/reset-password`,
      ...(captchaToken ? { captchaToken } : {}),
    });
    return error ? authFail(error) : { ok: true };
  } catch {
    return NETWORK;
  }
}

export async function setNewPassword(password: string): Promise<Done> {
  try {
    const { error } = await db().auth.updateUser({ password });
    return error ? authFail(error) : { ok: true };
  } catch {
    return NETWORK;
  }
}

export async function hasSession(): Promise<boolean> {
  try {
    const { data } = await db().auth.getSession();
    return Boolean(data.session);
  } catch {
    return false;
  }
}

/** The invite token a partner signed up with, until it is used. */
export async function pendingInvite(): Promise<string | null> {
  try {
    const { data } = await db().auth.getSession();
    const t = data.session?.user.user_metadata?.["invite_token"];
    return typeof t === "string" && t ? t : null;
  } catch {
    return null;
  }
}

export async function clearPendingInvite(): Promise<void> {
  try {
    await db().auth.updateUser({ data: { invite_token: null } });
  } catch {
    // harmless: the invite is single use, so a stale token is refused next time
  }
}

/** Removes the person from the street, then their login and everything kept with it. */
export async function deleteAccount(
  householdId?: string | null,
): Promise<Done<{ warning?: string }>> {
  let soleHousehold: string | null = null;
  const source = await attempt(() => call<{ state: State; me: Me | null }>(rpc, "street_view", {}));
  if (!source.ok) return source;
  const ownId = source.value.me?.household_id;
  const own = source.value.state.households.find((h) => h.id === ownId);
  const isOnlyMember = !ownId || own?.people.filter((p) => p.joined).length === 1;
  if (householdId && ownId === householdId && isOnlyMember) soleHousehold = householdId;
  // the picture first: the database may not delete stored files itself
  if (soleHousehold && !(await removePictureFile(soleHousehold)))
    return fail(
      "picture",
      `${appName()} could not remove your old picture. Your account is still here. Try deleting it again.`,
    );
  const operation = isOnlyMember ? "retire" : "intimate-retire";
  const { data, error } = await db().functions.invoke("odp-managed", { body: { operation } });
  if (error || data?.ok !== true)
    return fail(
      "space_partial",
      `${appName()} could not remove your profile data. Your account is still here. Try again.`,
    );
  const r = await attempt(() => call(rpc, "delete_my_account", {}));
  if (!r.ok)
    return fail(
      "space_partial",
      `${appName()} could not remove your account. Try deleting it again.`,
    );
  try {
    await db().auth.signOut({ scope: "local" });
  } catch {
    // the login is gone already; the local session is dropped with it
  }
  return { ok: true };
}

// ---- invites and the assistant key --------------------------------------------------------------

export type InviteLink = { person_id: string; name: string; token: string };

export async function myInvites(): Promise<Done<{ invites: InviteLink[] }>> {
  const r = await attempt(() => call<InviteLink[]>(rpc, "my_invites", {}));
  return r.ok ? { ok: true, invites: r.value ?? [] } : r;
}

export type InviteInfo = { name: string; household: string; invited_by: string; people: string[] };

export async function inviteInfo(token: string): Promise<Done<{ info: InviteInfo }>> {
  const r = await attempt(() => call<InviteInfo>(rpc, "invite_info", { p_token: token }));
  return r.ok ? { ok: true, info: r.value } : r;
}

export async function acceptInvite(token: string): Promise<Done<{ household: string }>> {
  const r = await attempt(() =>
    call<{ household: string }>(rpc, "accept_invite", { p_token: token }),
  );
  return r.ok ? { ok: true, household: r.value.household } : r;
}

/** A new personal assistant address; the key is shown once and the old one stops working. */
export async function rotateKey(): Promise<Done<{ key: string }>> {
  const r = await attempt(() => call<string>(rpc, "rotate_assistant_key", {}));
  return r.ok ? { ok: true, key: r.value } : r;
}

// ---- chat ---------------------------------------------------------------------------------------

export async function listConversations(): Promise<Done<{ conversations: ConversationView[] }>> {
  const r = await attempt(() => call<ConversationView[]>(rpc, "list_conversations", {}));
  return r.ok ? { ok: true, conversations: r.value ?? [] } : r;
}

export type MessagesPage = { conversation: ConversationView; messages: MessageView[] };

/** The newest messages, or only those after (polling) or before (paging) a message. */
export async function readMessages(
  conversationId: string,
  opts: { before?: string; after?: string; limit?: number } = {},
): Promise<Done<MessagesPage>> {
  const r = await attempt(() =>
    call<MessagesPage>(rpc, "read_messages", {
      p_conversation_id: conversationId,
      p_before: opts.before ?? null,
      p_after: opts.after ?? null,
      p_limit: opts.limit ?? 50,
    }),
  );
  return r.ok ? { ok: true, ...r.value } : r;
}

export async function sendMessage(
  conversationId: string,
  text: string,
): Promise<Done<{ message: MessageView }>> {
  const r = await attempt(() =>
    call<MessageView>(rpc, "send_message", { p_conversation_id: conversationId, p_text: text }),
  );
  return r.ok ? { ok: true, message: r.value } : r;
}

export async function markRead(conversationId: string): Promise<Done> {
  const r = await attempt(() =>
    call(rpc, "mark_conversation_read", { p_conversation_id: conversationId }),
  );
  return r.ok ? { ok: true } : r;
}

// ---- block and report ---------------------------------------------------------------------------

export async function blockHousehold(householdId: string): Promise<Done> {
  const r = await attempt(() => call(rpc, "block_household", { p_household_id: householdId }));
  return r.ok ? { ok: true } : r;
}

export async function unblockHousehold(householdId: string): Promise<Done> {
  const r = await attempt(() => call(rpc, "unblock_household", { p_household_id: householdId }));
  return r.ok ? { ok: true } : r;
}

export type Blocked = { household_id: string; display_name: string; at: string };

export async function myBlocks(): Promise<Done<{ blocks: Blocked[] }>> {
  const r = await attempt(() => call<Blocked[]>(rpc, "my_blocks", {}));
  return r.ok ? { ok: true, blocks: r.value ?? [] } : r;
}

export async function reportHousehold(input: {
  household_id: string;
  reason: string;
  conversation_id?: string | undefined;
  block: boolean;
  kind: "selling" | "other";
}): Promise<Done> {
  const r = await attempt(() =>
    call(rpc, "report_household", {
      p_kind: input.kind,
      p_household_id: input.household_id,
      p_reason: input.reason,
      p_conversation_id: input.conversation_id ?? null,
      p_block: input.block,
    }),
  );
  if (r.ok) runAfterSave();
  return r.ok ? { ok: true } : r;
}

// ---- account settings ---------------------------------------------------------------------------

export async function setEmailNotifications(on: boolean): Promise<Done> {
  const r = await attempt(() => call(rpc, "set_email_notifications", { p_on: on }));
  return r.ok ? { ok: true } : r;
}

// ---- the profile's picture ----------------------------------------------------------------------

export const PICTURE_BUCKET = "pictures";
const pictureName = (householdId: string) => `${householdId}/picture.webp`;

/**
 * Makes any image the browser can read into a square WebP of at most 800 by 800 pixels and well
 * under the bucket's 1 MB, cropped to the middle. Runs in the browser.
 */
export { squarePicture } from "./picture";
import { squarePicture } from "./picture";

export type PictureKind = "photo" | "avatar" | "game_character";

/** A file made square for the profile, or a refusal in plain words. */
export async function squareOrFail(file: File): Promise<Done<{ blob: Blob }>> {
  try {
    return { ok: true, blob: await squarePicture(file) };
  } catch {
    return fail(
      "bad_picture",
      "That file could not be read as a picture. Try a JPEG, PNG or WebP image.",
    );
  }
}

/** Uploads the profile's picture (replacing the old one), made square already, and shows it. */
export async function uploadPicture(
  householdId: string,
  blob: Blob,
  kind: PictureKind,
): Promise<Done> {
  try {
    if (blob.size > 1024 * 1024 || !["image/webp", "image/jpeg", "image/png"].includes(blob.type))
      return fail("picture", "Use a JPEG, PNG or WebP image under 1 MB.");
    const connection = await restoreSpace();
    if (!connection) return fail("space_auth", "Your gallery is unavailable right now.");
    requireOwnerSpace(connection);
    await assertPortableOwner(connection.did, householdId);
    const record = await connection.space.getProfile(connection.did);
    if (!record) return fail("space_profile", "Save your profile before adding a picture.");
    const image = await connection.space.uploadBlob(blob);
    const current = Array.isArray(record["images"])
      ? (record["images"] as Record<string, unknown>[])
      : [];
    const images = [
      { image, kind: kind.replaceAll("_", "-"), alt: "Profile picture" },
      ...current.slice(1),
    ];
    await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.profile", {
      ...record,
      images,
      picture: image,
      pictureKind: kind.replaceAll("_", "-"),
    });
    return { ok: true };
  } catch (error) {
    console.error(error);
    return fail("upload", "The picture could not be uploaded. Try again.");
  }
}

/** Only the kind of picture changes (photo, avatar, game character). */
export async function setPictureKind(kind: PictureKind): Promise<Done> {
  try {
    const connection = await restoreSpace();
    if (!connection) return fail("space_auth", "Your gallery is unavailable right now.");
    requireOwnerSpace(connection);
    await assertPortableOwner(connection.did);
    const record = await connection.space.getProfile(connection.did);
    if (!record) return fail("space_profile", "Save your profile first.");
    const images = Array.isArray(record["images"])
      ? [...(record["images"] as Record<string, unknown>[])]
      : [];
    if (!images[0]) return { ok: true };
    images[0] = { ...images[0], kind: kind.replaceAll("_", "-") };
    await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.profile", {
      ...record,
      images,
      pictureKind: kind.replaceAll("_", "-"),
    });
    return { ok: true };
  } catch (error) {
    console.error(error);
    return fail("picture", "The picture kind could not be changed. Try again.");
  }
}

/** True when the profile's stored picture is gone (or there was none). */
async function removePictureFile(householdId: string): Promise<boolean> {
  try {
    const { error } = await db()
      .storage.from(PICTURE_BUCKET)
      .remove([pictureName(householdId)]);
    if (error) console.error(error);
    return !error;
  } catch {
    return false;
  }
}

export async function removePicture(householdId: string): Promise<Done> {
  try {
    const connection = await restoreSpace();
    if (!connection) return fail("space_auth", "Your gallery is unavailable right now.");
    await assertPortableOwner(connection.did, householdId);
    const record = await connection.space.getProfile(connection.did);
    if (!record) return { ok: true };
    const images = Array.isArray(record["images"])
      ? (record["images"] as Record<string, unknown>[]).slice(1)
      : [];
    const next = { ...record };
    if (images.length && images[0]) {
      next["images"] = images;
      next["picture"] = images[0]["image"];
      next["pictureKind"] = images[0]["kind"];
    } else {
      delete next["images"];
      delete next["picture"];
      delete next["pictureKind"];
    }
    await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.profile", next);
    return { ok: true };
  } catch (error) {
    console.error(error);
    return fail("picture", "The picture could not be removed. Try again.");
  }
}

// ---- after saving -------------------------------------------------------------------------------

// The actions that save a text a profile shows; the extensions are told after each (runAfterSave).
const PROFILE_TEXT_ACTIONS: ReadonlySet<Action["type"]> = new Set([
  "turnOnLight",
  "editLight",
  "updateProfile",
  "updatePartner",
]);
