import { matchesListingTarget } from "@/lib/space-address";
import { isOwnListing } from "../../../supabase/functions/_shared/app-origin";
// What the app (the people door) asks of its database, from the browser, as the signed-in person.
// Sign-up and sign-in are Supabase Auth; everything else is a Postgres function that checks the
// protocol's rules itself (rpc.ts). Every answer is { ok: true, ... } or a refusal in plain words.
import { appName, PROVIDER_LABEL, settings, type SignInProvider } from "@/config/settings";
import { plainText } from "@/lib/plain";
import { confirmAddress, safeNext } from "@/lib/auth-next";
import {
  dropPermission,
  LAB_ENABLED,
  OwnerSpaceRequired,
  requireOwnerSpace,
  restoreSpace,
  type SpaceConnection,
} from "@/lib/open-dating/auth";
import {
  assertPortableOwner,
  bindPortableProfile,
  overlayOwnSpaceProfile,
  savePortableProfile,
  validTiming,
} from "@/lib/open-dating/bridge";
import { ProfileInterestsChanged, type RecordValue } from "@/lib/open-dating/space";
import { AccountRefused, accountShut, type DatingAccount } from "@/lib/open-dating/own-account";
import {
  deleteChats,
  deleteProfile,
  endSpaces,
  removeOurListing,
  stopReadingChats,
  stopSharing,
} from "@/lib/open-dating/account-space";
import { accountHomes } from "@/lib/open-dating/connect-account";
import { profileWithAnswers, withoutFoundIds } from "@/lib/open-dating/found-profile";
import { withSampleMedia } from "@/lib/open-dating/sample-media";
import { readOwnerMedia } from "@/lib/open-dating/owner-media";
import { copyChatsSoon } from "@/lib/open-dating/chat-copies";
import type { Action, HouseholdInputData, ListingInputData } from "@/protocol/actions";
import { profileOf } from "@/protocol/ops";
import type { ReportKind } from "@/protocol/report-kinds";
import { ProtocolError } from "@/protocol/rules";
import type {
  AppChoices,
  ConversationView,
  EarlierChat,
  EarlierLine,
  Listing,
  MessageView,
  State,
} from "@/protocol/types";
import { runAfterSave } from "@/extensions/registry";
import { TERMS_VERSION } from "@/lib/legal";
import { BREACHED, PASSWORD_MIN } from "@/lib/password";
import { anonClient, db, storedLogin } from "./client";
import { clearLocalLeftovers } from "./local-leftovers";
import { queuesCheck } from "./check-queue";
import { forgetIntimateTags, withIntimateTags, withoutIntimateTags } from "./intimate-tags";
import { actionToRpc, call, type Rpc } from "./rpc";

export { myIntimateTags, saveIntimateTags, type IntimateTagSettings } from "./intimate-tags";

/** What the browser may know about the signed-in person. */
export type Me = {
  person_id: string;
  name: string;
  /** null for an account made in another app (Telegram), which has no address anyone reads */
  email: string | null;
  /** the app such an account signs in with ("Telegram") */
  signed_in_with?: string;
  age: number;
  /** false until the person has given their name, age and consent (they signed in with a code) */
  finished: boolean;
  household_id: string | null;
  has_assistant_key: boolean;
  /** emails about likes, open doors and messages */
  email_notifications: boolean;
  /** unread chat messages, all conversations together */
  unread: number;
  /** Only for the owner of a profile that is hidden while it is looked at. */
  held?: { at: string; reason: string; closed: boolean };
  /** Only for the owner of a profile that waits for its automatic check, so others cannot see it yet. */
  checking?: true;
  /** Only for someone whose own dating account was not read here yet: until then nobody sees them and
   * they see nobody (0107_earlier_chats.sql). */
  reading?: true;
};

export type Fail = { ok: false; code: string; error: string };
export type Done<T = object> = ({ ok: true } & T) | Fail;

const fail = (code: string, error: string): Fail => ({ ok: false, code, error: plainText(error) });
const NETWORK = fail(
  "network",
  `${appName()} could not reach its server. Check your connection and try again.`,
);
const spacePortraits = new Map<string, string>();
/**
 * A main picture that could not be had (others get none while it is checked or when it was kept off, or its
 * home is away) is asked for again after a minute, not with every look at the board.
 */
const PICTURE_AGAIN_MS = 60_000;
const ownerPortraits = new Map<string, { picture: Promise<string>; missingSince?: number }>();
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

export async function loadBrowse(
  onEarly?: (state: State, me: Me | null, profilesReady: boolean) => void,
): Promise<
  { ok: true; state: State; me: Me | null } | (Fail & { partial?: { state: State; me: Me } })
> {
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
  type Browse = {
    state: State;
    me: Me | null;
    odp_links?: OdpLink[];
    odp_member_keys?: { household_id: string; person_id: string; member_key: string }[];
    odp_sample_ids?: string[];
  };
  const readBrowse = () =>
    attempt(async () => {
      const [browse, choices] = await Promise.all([
        call<Browse>(rpc, "browse_view", {}),
        // A database that predates app_choices offers today's choices: no choices on the state.
        call<AppChoices>(rpc, "app_choices", {}).catch((e: unknown) => {
          if (e instanceof ProtocolError && e.code === "function_missing") return undefined;
          throw e;
        }),
      ]);
      const state: State = {
        ...withoutIntimateTags(browse.state),
        ...(choices ? { choices } : {}),
      };
      return { ...browse, state };
    });
  // Without a Space connection of their own, visitors see only server-allowlisted fictional
  // samples. Their profile words come from Space; the original demo portraits are bundled art.
  const sampleOnly = (browse: Browse): State => {
    const ids = new Set(browse.odp_sample_ids ?? []);
    const households = withSampleMedia(
      browse.state.households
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
      ...browse.state,
      households,
      listings: browse.state.listings.filter(
        (l) => visible.has(l.household_id) && l.status === "on" && validTiming(l.when),
      ),
      likes: [],
    };
  };
  let r = await readBrowse();
  if (!r.ok) return r;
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
            listings: [
              ...preview.listings,
              ...r.value.state.listings.filter((l) => l.household_id === own.id),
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
    const connection =
      LAB_ENABLED || hasLegacyLinks
        ? await restoreSpace({ makeAccount: Boolean(r.value.me.household_id) })
        : null;
    const ownId = r.value.me.household_id;
    if (
      connection?.ownerSpace &&
      ownId &&
      (r.value.odp_links ?? []).some((item) => item.household_id === ownId && !item.space_uri)
    ) {
      // Opening the owner session may have moved the live link into the private Space.
      r = await readBrowse();
      if (!r.ok) return r;
      if (!r.value.me) throw new Error(`${appName()} account session ended during Space refresh`);
    }
    let sharedReadFailed = false;
    // the member's own Space could not be opened: only their own profile is affected, not the profiles
    // of others the server already projected
    let ownReadFailed = false;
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
      try {
        const { data, error } = await db().functions.invoke("odp-bind", {
          body: { operation: "sync", delegationToken: await connection.delegationToken() },
        });
        if (error || !data?.ok) throw new Error("Could not refresh the dating Space index");
        lastSpaceIndexSync = Date.now();
        lastSpaceIndexDid = connection.did;
      } catch (error) {
        console.warn("Could not refresh the dating Space index", error);
        sharedReadFailed = true;
      }
      if (!sharedReadFailed) {
        r = await readBrowse();
        if (!r.ok) return r;
        if (!r.value.me) throw new Error(`${appName()} account session ended during Space refresh`);
      }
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
            let asked = ownerPortraits.get(key);
            if (!asked || (asked.missingSince ?? Infinity) + PICTURE_AGAIN_MS < Date.now()) {
              asked = {
                // the board waits for it
                picture: readOwnerMedia(household.id, "image", 0, AbortSignal.timeout(20_000))
                  .then((blob) => (blob ? URL.createObjectURL(blob) : ""))
                  .catch(() => ""),
              };
              ownerPortraits.set(key, asked);
            }
            picture = await asked.picture;
            if (!picture) asked.missingSince ??= Date.now();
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
    // The words of a profile in the old shared Space never passed the text check, so only the
    // profile's own people read them in their browser; everyone else sees what the server projected.
    const ownLegacy = legacy.filter((link) => link.household_id === me.household_id);
    const reader =
      !sharedReadFailed && connection && ownLegacy.length
        ? await connection.reader().catch((error: unknown) => {
            console.warn("Could not open the dating Space", error);
            ownReadFailed = true;
            return null;
          })
        : null;
    for (const link of legacy) {
      // The server already checked and projected the operator-held samples. Its allowlist and
      // media read-through are available to every visitor, including a connected member. Reading
      // ten sample Spaces again in this browser delayed every page and could empty Browse.
      const household = state.households.find((h) => h.id === link.household_id);
      if (!household?.people[0]) continue;
      // The database decides who may be seen: a household whose listing it did not hand over (a
      // like names it, Browse would not show it) never gets one written in from its Space record.
      if (!state.listings.some((l) => l.household_id === household.id)) continue;
      if (link.household_id !== me.household_id) {
        // what the server projected stands, unless the index refresh failed and it may be stale
        if (!sharedReadFailed) valid.add(household.id);
        continue;
      }
      if (!reader) continue;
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
          !matchesListingTarget(listing["profile"], link.profile_uri) ||
          !isOwnListing(listing["createdBy"], settings().appOrigin, true) ||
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
        // A picture read straight from the shared Space never passed the picture check, so only the
        // profile's own people see it here; everyone else's pictures come through the server's gate.
        if (cid && household.id === r.value.me.household_id) {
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
      listings: [
        ...state.listings.filter((l) => valid.has(l.household_id)),
        ...sampleState.listings,
      ],
      likes: state.likes.filter(
        (k) => valid.has(k.from_household_id) && valid.has(k.to_household_id),
      ),
    };
    // Applicable profiles can appear while their optional, viewer-specific details are checked.
    onEarly?.(state, me, !(sharedReadFailed || ownReadFailed));
    if (sharedReadFailed || ownReadFailed)
      return {
        ...fail("space_read", "Could not read dating profiles from their Space. Try again."),
        partial: { state, me },
      };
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
  if (r.ok && queuesCheck(fn)) runAfterSave();
  // a yes opens a chat, with the like's words as its first message
  if (r.ok && fn === "answer_like") copyChatsSoon();
  return r.ok ? { ok: true } : r;
}

export type FinishInput = {
  household?: HouseholdInputData | undefined;
  listing: ListingInputData;
  edit_listing_id?: string | undefined;
  self_tags?: { tags?: string[] | undefined; interests?: string[] | undefined };
  tag_baseline?: Record<string, { tags: string[]; interests: string[] }>;
  /** the answers came out of the profile in the member's own account, which stays as it is */
  keep_profile?: true;
};

/** The refusal for a second profile; the wizard sends the person to the one there is (My profile). */
const HAS_PROFILE = fail(
  "has_profile",
  "Your account has a profile already, and an account has one. Change it in My profile.",
);

/** Creates the account's profile, or with `edit_listing_id` saves the profile editor, in one call. */
export async function finishWizard(input: FinishInput): Promise<Done<{ listing: Listing }>> {
  let importedOwnerKey: string | null = null;
  let importedConnection: NonNullable<Awaited<ReturnType<typeof restoreSpace>>> | null = null;
  let importedProfile: RecordValue | null = null;
  try {
    const current = await call<{ state: State; me: Me | null }>(rpc, "browse_view", {});
    if (!current.me) return fail("space_auth", `Sign in to ${appName()} first.`);
    // An account has one profile: creating a second is refused before anything is written, so a
    // retry of a profile that was made already cannot rewrite its Space records first.
    const made = !input.edit_listing_id ? profileOf(current.state, current.me.household_id) : null;
    if (made) {
      // The profile was made by an earlier press whose last step failed (its link to the member's own
      // account): this press finishes that step. A profile that has its link is a real second one.
      const { data: ownLink, error: ownLinkError } = await db().rpc("my_odp_link");
      if (ownLinkError) throw ownLinkError;
      if (ownLink?.did) return HAS_PROFILE;
      try {
        await bindPortableProfile();
      } catch (error) {
        console.error(error);
        if (error instanceof AccountRefused) return fail("space_link", error.message);
        return fail(
          "space_link",
          `Your profile was saved, but ${appName()} could not finish setting it up. Try again.`,
        );
      }
      return { ok: true, listing: made };
    }
    const connection = await restoreSpace();
    if (!connection)
      return fail(
        "space_auth",
        accountShut(
          "Your profile could not be prepared right now. Your answers are saved here. Try again later.",
        ),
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
      if (input.household && !input.keep_profile)
        importedProfile = profileWithAnswers(existing, input.household, current.me, selectedKey);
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
    call<Listing>(rpc, "finish_wizard", {
      p_household: input.household ? withoutFoundIds(input.household) : null,
      p_listing: input.listing,
      p_edit_listing_id: input.edit_listing_id ?? null,
    }),
  );
  if (!r.ok && r.code === "has_profile") return HAS_PROFILE;
  // A refusal with words of its own (an age, a boundary) is shown as it is: pressing Save again
  // cannot help there. "Try the same save again" is for an answer that never came or says nothing.
  if (!r.ok && !["network", "error", "function_missing"].includes(r.code)) return r;
  if (!r.ok)
    return fail(
      "space_partial",
      importedConnection
        ? "Your profile was left unchanged. Try again."
        : "Your profile was only partly saved. Nothing you typed is lost. Press save again.",
    );
  runAfterSave();
  try {
    if (importedConnection && importedProfile)
      await importedConnection.space.putRawRecord(
        importedConnection.did,
        "com.opendatingprotocol.profile",
        importedProfile,
      );
    if (importedConnection)
      await importedConnection.space.saveListing(importedConnection.did, r.value);
    await bindPortableProfile(importedOwnerKey ?? undefined);
    if (importedConnection) sessionStorage.removeItem(`odp_import_owner:${importedConnection.did}`);
  } catch (error) {
    console.error(error);
    if (error instanceof AccountRefused) return fail("space_link", error.message);
    return fail(
      "space_link",
      `Your profile was saved, but ${appName()} could not finish setting it up. Try again.`,
    );
  }
  return { ok: true, listing: r.value };
}

// ---- accounts ---------------------------------------------------------------------------------

export type SignUpData = {
  email: string;
  password: string;
  name: string;
  /** YYYY-MM-DD; the database refuses under 18 and keeps it, so the age follows birthdays */
  birth_date: string;
  consent: boolean;
};

// Supabase Auth's own messages, in Cherishly's words.
function authFail(
  e: {
    message?: string | undefined;
    status?: number | undefined;
    code?: string | undefined;
    /** a weak password's reasons: "length", "characters" or "pwned" */
    reasons?: string[] | undefined;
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
  if ((code === "weak_password" || m.includes("password should")) && e?.reasons?.includes("pwned"))
    return fail("weak_password", BREACHED);
  if (code === "weak_password" || m.includes("password should"))
    return fail(
      "weak_password",
      `Choose a longer password: at least ${PASSWORD_MIN} characters. A few words in a row work well.`,
    );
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
      `${appName()} could not make this account. Check your name, your date of birth and the tick.`,
    );
  if (!e?.status) return NETWORK;
  return fail("auth", "That did not work. Try again in a moment.");
}

/**
 * Makes a login. Supabase sends one email to confirm the address; the person is signed in once they
 * open its link. An invite token (from a partner's link) travels with the account and is used at
 * the first sign-in. `next` is the page the link leads on to (a result they asked to keep, say).
 */
export async function signUp(
  d: SignUpData,
  inviteToken?: string,
  extraData?: Record<string, string>,
  captchaToken?: string,
  next?: string,
): Promise<Done<{ email: string }>> {
  try {
    const { data, error } = await db().auth.signUp({
      email: d.email.trim().toLowerCase(),
      password: d.password,
      options: {
        emailRedirectTo: confirmAddress(origin(), next),
        ...(captchaToken ? { captchaToken } : {}),
        data: {
          name: d.name.trim(),
          birth_date: d.birth_date,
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

export async function resendConfirmation(
  email: string,
  captchaToken?: string,
  next?: string,
): Promise<Done> {
  try {
    const { error } = await db().auth.resend({
      type: "signup",
      email: email.trim().toLowerCase(),
      options: {
        emailRedirectTo: confirmAddress(origin(), next),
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

/**
 * Sends a six-digit code to the address; a new address gets an unfinished account. For a new
 * address Supabase sends its "Confirm signup" email, whose link leads to the confirmation page like
 * a sign-up's (`next`, where the sign-in began, travels in its path). Without a redirect the link
 * would fall back to the site's root, where an email link's code is not taken.
 */
export async function requestSignInCode(
  email: string,
  captchaToken?: string,
  next?: string,
): Promise<Done> {
  try {
    const { error } = await db().auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: {
        shouldCreateUser: true,
        emailRedirectTo: confirmAddress(origin(), next),
        ...(captchaToken ? { captchaToken } : {}),
      },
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
  const safe = safeNext(next);
  const back = safe ? `?next=${encodeURIComponent(safe)}` : "";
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

export type FinishSignUpData = { name: string; birth_date: string; consent: boolean };

/** Gives the details a code sign-in did not bring; the database refuses anything short of an adult's consent. */
export async function finishSignUp(d: FinishSignUpData): Promise<Done> {
  const r = await attempt(() =>
    call(rpc, "finish_sign_up", {
      p_name: d.name.trim(),
      // the database refuses a date under 18 and keeps it (0088)
      p_birth_date: d.birth_date,
      p_consent: d.consent,
      p_terms: TERMS_VERSION,
    }),
  );
  return r.ok ? { ok: true } : r;
}

export async function signOut(): Promise<Done> {
  forgetIntimateTags();
  try {
    await db().auth.signOut({ scope: "local" });
    await clearLocalLeftovers();
    return { ok: true };
  } catch {
    return NETWORK;
  }
}

/**
 * Ends the person's assistant address and their sessions on every device. If a server step fails,
 * sign out on this device and tell the person what they still need to end after signing in again.
 */
export async function signOutEverywhere(): Promise<Done> {
  forgetIntimateTags();
  const assistant = await attempt(() => call(rpc, "revoke_my_assistant_key", {}));
  const retry = "Sign in again and choose Sign out everywhere once more.";
  try {
    const { error } = await db().auth.signOut({ scope: "global" });
    if (!error) {
      await clearLocalLeftovers();
      return assistant.ok
        ? { ok: true }
        : fail(
            "assistant_not_revoked",
            `You are signed out on every device. Your assistant address may still work. ${retry}`,
          );
    }
  } catch {
    // the same as a refusal: this device is signed out below all the same
  }
  try {
    await db().auth.signOut({ scope: "local" });
  } catch {
    // Supabase ordinarily removes local storage before trying the server. Check below either way.
  }
  if (storedLogin())
    return fail(
      "sign_out_failed",
      "This browser is still signed in. Try Sign out everywhere again.",
    );
  await clearLocalLeftovers();
  const assistantStatus = assistant.ok ? "" : " Your assistant address may still work.";
  return fail(
    "others_signed_in",
    `You are signed out on this device, but your other devices could not be signed out yet.${assistantStatus} ${retry}`,
  );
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

export async function setNewPassword(password: string, recoveryAccount: string): Promise<Done> {
  try {
    const current = await db().auth.getSession();
    const session = current.data.session;
    const inactive = fail(
      "recovery_ended",
      "This reset link is no longer active. Ask for a new one.",
    );
    if (current.error || !session || session.user.id !== recoveryAccount) return inactive;

    // updateUser reads the client's session again. Use an isolated client so another tab signing
    // in cannot make this request change that tab's account instead of the recovery account.
    const recovery = anonClient(`cherishly-recovery-${crypto.randomUUID()}`).auth;
    try {
      const { data, error } = await recovery.setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      });
      if (error || data.session?.user.id !== recoveryAccount) return inactive;
      const updated = await recovery.updateUser({ password });
      return updated.error ? authFail(updated.error) : { ok: true };
    } finally {
      await recovery.dispose();
    }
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

/** What the member reads before they leave, and what stands in the way ("reason"). */
export type LeavingLook = {
  /** the dating account when only its owner can open it */
  own: DatingAccount | null;
  /** the home's name, when it is known */
  home: string | null;
  /** where the home sends its sign-in code; null for an account of the member's own */
  email: string | null;
  /** other apps may use this account too, as far as anybody here knows */
  elsewhere: boolean;
  reason: LeavingRefusal | null;
};
export type LeavingRefusal =
  "no_own_account" | "no_email" | "address_taken" | "copies_waiting" | "no_permission";

type Answered = Record<string, unknown>;

/** One operation on the member's dating account; a refusal keeps the server's code and words. */
async function askAccount(
  operation: string,
  input: Answered = {},
): Promise<Done<{ value: Answered }>> {
  try {
    const { data, error } = await db().functions.invoke("odp-managed", {
      body: { ...input, operation },
    });
    if (!error && data?.ok === true) return { ok: true, value: data as Answered };
    const reply =
      error?.context instanceof Response
        ? ((await error.context.json().catch(() => null)) as Answered | null)
        : null;
    return fail(
      typeof reply?.["code"] === "string" ? reply["code"] : "space_partial",
      typeof reply?.["error"] === "string" ? reply["error"] : "",
    );
  } catch {
    return NETWORK;
  }
}

/** Where the member stands. Whether they chose their own password may be found out by this very look. */
async function lookAtAccount() {
  const first = await askAccount("leave-look");
  return !first.ok && first.code === "own_password" ? await askAccount("leave-look") : first;
}

const ownOf = (value: Answered): DatingAccount | null =>
  (value["account"] === "own" || value["account"] === "own_password") &&
  typeof value["did"] === "string"
    ? { did: value["did"], state: value["account"] }
    : null;
const wordOf = (value: unknown) => (typeof value === "string" ? value : null);
const listOf = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** This browser's way into the member's own account, or null when they have to allow the app first. */
async function openOwnAccount(own: DatingAccount) {
  const connection = await restoreSpace().catch(() => null);
  return connection?.own && connection.did === own.did ? connection : null;
}

async function homeName(connection: SpaceConnection): Promise<string | null> {
  const address = await connection.home();
  if (!address) return null;
  const known = await accountHomes().catch(() => []);
  return (
    known.find((home) => home.url.replace(/\/$/, "") === address)?.name ?? new URL(address).hostname
  );
}

/**
 * What leaving, or deleting everything, means for this member. Changes nothing they have. For somebody
 * who wants to leave, the messages that are still missing in their account are written at once.
 */
export async function lookAtLeaving(leaving: boolean): Promise<Done<{ look: LeavingLook }>> {
  const seen = await lookAtAccount();
  if (!seen.ok)
    return fail(seen.code, `${appName()} could not look at your account just now. Try again.`);
  const value = seen.value;
  const own = ownOf(value);
  const waiting = Number(value["waiting"]) > 0;
  if (leaving && waiting) copyChatsSoon();
  if (own) {
    const connection = await openOwnAccount(own);
    const reason = !connection ? "no_permission" : waiting ? "copies_waiting" : null;
    const home = (connection && (await homeName(connection))) ?? wordOf(value["home"]);
    return { ok: true, look: { own, home, email: null, elsewhere: true, reason } };
  }
  return {
    ok: true,
    look: {
      own: null,
      home: wordOf(value["home"]),
      email: wordOf(value["email"]),
      elsewhere: value["elsewhere"] === true,
      reason:
        value["account"] === "managed"
          ? (wordOf(value["reason"]) as LeavingRefusal | null)
          : "no_own_account",
    },
  };
}

const UNFINISHED = () =>
  `${appName()} could not finish this. Your login is still here, so you can do it again.`;

/**
 * What this browser does in an account only its owner can open, before the app forgets it. Deleting
 * everything begins with the chats: a permission that does not cover that is refused before anything
 * else is gone. Every step can be done again.
 */
async function clearOwnAccount(
  own: DatingAccount,
  facts: Answered,
  deleteHousehold?: string,
): Promise<Done> {
  const connection = await openOwnAccount(own);
  const allowFirst = fail(
    "no_permission",
    `${appName()} needs your permission on this device first.`,
  );
  if (!connection) return allowFirst;
  const everything = deleteHousehold !== undefined;
  if (everything) {
    const held = await attempt(() =>
      call<boolean>(rpc, "hold_my_chat_copies", { p_household_id: deleteHousehold }),
    );
    if (!held.ok) return held;
    if (!held.value)
      return fail(
        "try_again",
        "Your chats are being copied right now. Nothing is deleted yet. Try again in a minute.",
      );
  }
  try {
    if (everything) await deleteChats(connection);
    const readers = listOf(facts["readers"]);
    await stopReadingChats(connection, readers);
    await stopSharing(connection, [
      ...(await accountHomes()).map((home) => home.clientId),
      ...readers,
    ]);
    await endSpaces(connection.request, listOf(facts["ownSpaces"]));
    if (everything) await deleteProfile(connection);
    return { ok: true };
  } catch (error) {
    console.error(error);
    const status = (error as { status?: unknown }).status;
    return status === 401 || status === 403 ? allowFirst : fail("space_partial", UNFINISHED());
  }
}

/** The app forgets the account. For one of the member's own, a backup copy may still be there. */
async function forgetAccount(
  operation: "leave" | "retire" | "intimate-retire" | "delete-everything",
  input?: Answered,
) {
  const done = await askAccount(operation, input);
  if (
    !done.ok &&
    operation === "delete-everything" &&
    (done.code === "network" || done.code === "space_partial")
  )
    return fail(
      done.code,
      `${appName()} could not confirm that your account was deleted. Try signing in again to check.`,
    );
  if (!done.ok)
    return done.code === "space_partial" || !done.error
      ? fail(done.code, UNFINISHED())
      : fail(done.code, `${done.error} Your login is still here.`);
  if (done.value["copyLeft"] === true && operation !== "intimate-retire")
    return fail(
      "backup_left",
      "The backup copy of your profile and chats could not be deleted yet. Your login is still here. Try again in a few minutes.",
    );
  return done;
}

/** The last steps, the same for both ways: the picture, the login, and this device. */
async function endLogin(
  how: "leave_cherishly" | "delete_my_account",
  household: string | null,
  own: DatingAccount | null,
): Promise<Done> {
  // the picture first: the database may not delete stored files itself
  if (household && !(await removePictureFile(household)))
    return fail(
      "picture",
      `${appName()} could not remove your old picture. Your login is still here. Try again.`,
    );
  const r = await attempt(() => call(rpc, how, {}));
  if (!r.ok)
    return r.code === "copies_waiting"
      ? fail(r.code, `${r.error} Your login is still here. Try again in a minute.`)
      : fail("space_partial", UNFINISHED());
  return await clearEndedLogin(own);
}

/** Local cleanup after the server confirmed that the login is deleted. */
async function clearEndedLogin(own: DatingAccount | null): Promise<Done> {
  if (own) await dropPermission(own.did).catch(() => undefined);
  try {
    await db().auth.signOut({ scope: "local" });
  } catch {
    // the login is gone already; the local session is dropped with it
  }
  await clearLocalLeftovers();
  return { ok: true };
}

/** The login and everything kept here go; the profile and the chats stay in the member's own account. */
export async function leaveCherishly(householdId: string | null): Promise<Done> {
  const seen = await lookAtAccount();
  if (!seen.ok) return fail(seen.code, UNFINISHED());
  const own = ownOf(seen.value);
  if (own) {
    if (Number(seen.value["waiting"]) > 0)
      return fail(
        "copies_waiting",
        "Some of your messages are not in your account yet. Your login is still here. Try again in a minute.",
      );
    const cleared = await clearOwnAccount(own, seen.value);
    if (!cleared.ok) return cleared;
  }
  const left = await forgetAccount("leave");
  if (!left.ok) return left;
  return await endLogin("leave_cherishly", householdId, own);
}

/** Everything goes: the login, what is kept here, and the profile and the chats in the dating account. */
export async function deleteAccount(
  householdId?: string | null,
): Promise<Done<{ warning?: string }>> {
  const source = await attempt(() => call<{ state: State; me: Me | null }>(rpc, "browse_view", {}));
  if (!source.ok) return source;
  const ownId = source.value.me?.household_id;
  if (householdId && ownId !== householdId)
    return fail("profile_changed", "Your profile changed. Open your account and try again.");
  const household = source.value.state.households.find((h) => h.id === ownId);
  const alone = !ownId || household?.people.filter((p) => p.joined).length === 1;
  if (ownId && alone) {
    const seen = await lookAtAccount();
    if (!seen.ok) return fail(seen.code, UNFINISHED());
    const own = ownOf(seen.value);
    const cleared = own ? await clearOwnAccount(own, seen.value, ownId) : null;
    if (cleared && !cleared.ok) return cleared;
    if (seen.value["account"] !== "someone_else") {
      const gone = await forgetAccount("delete-everything", {
        householdId: ownId,
        personId: source.value.me?.person_id,
        clearedOwnDid: own?.did,
      });
      return gone.ok ? await clearEndedLogin(own) : gone;
    }
  }
  const gone = await forgetAccount(alone ? "retire" : "intimate-retire");
  if (!gone.ok) return gone;
  // Named only for a dating account of the member's own. When others stay in the profile, or nothing of
  // it was ever used here, the account keeps what is in it.
  const warning = Array.isArray(gone.value["ownSpaces"])
    ? await leaveOwnAccount(listOf(gone.value["ownSpaces"]))
    : undefined;
  const ended = await endLogin("delete_my_account", ownId && alone ? ownId : null, null);
  return ended.ok ? { ok: true, ...(warning ? { warning } : {}) } : ended;
}

/** The dating account stays the member's: this app only takes its own things out of it. */
async function leaveOwnAccount(intimateSpaces: string[]): Promise<string> {
  const gone = `Your ${appName()} account is deleted. Your profile stays in your own dating account`;
  try {
    const connection = await restoreSpace();
    if (!connection) throw new Error("There is no permission for the member's own account here");
    await removeOurListing(connection);
    await endSpaces(connection.request, intimateSpaces);
    await stopSharing(
      connection,
      (await accountHomes()).map((home) => home.clientId),
    );
    return `${gone}, and ${appName()} no longer shows it.`;
  } catch (error) {
    console.error(error);
    return `${gone}, where ${appName()} could not take itself off the list of apps that may show it.`;
  }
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
  if (r.ok) copyChatsSoon();
  return r.ok ? { ok: true, message: r.value } : r;
}

export async function markRead(conversationId: string): Promise<Done> {
  const r = await attempt(() =>
    call(rpc, "mark_conversation_read", { p_conversation_id: conversationId }),
  );
  return r.ok ? { ok: true } : r;
}

// Chats the member had in another app, or that nobody can write in any more: only to be read.

export type EarlierChatRow = EarlierChat & { last_message: EarlierLine };

export async function listEarlierChats(): Promise<Done<{ chats: EarlierChatRow[] }>> {
  const r = await attempt(() => call<EarlierChatRow[]>(rpc, "list_earlier_chats", {}));
  return r.ok ? { ok: true, chats: r.value ?? [] } : r;
}

export type EarlierPage = { conversation: EarlierChat; messages: EarlierLine[] };

/** Its newest lines, or those before one; or the conversation it has become. */
export async function readEarlierChat(
  chatId: string,
  opts: { before?: string; limit?: number } = {},
): Promise<Done<EarlierPage | { opened_as: string }>> {
  const r = await attempt(() =>
    call<EarlierPage | { opened_as: string }>(rpc, "read_earlier_chat", {
      p_chat_id: chatId,
      p_before: opts.before ?? null,
      p_limit: opts.limit ?? 50,
    }),
  );
  return r.ok ? { ok: true, ...r.value } : r;
}

/** The member's private note about such a chat; an empty one takes it away. */
export async function noteEarlierChat(
  chatId: string,
  note: string,
): Promise<Done<{ note: string }>> {
  const r = await attempt(() =>
    call<{ note?: string }>(rpc, "note_earlier_chat", { p_chat_id: chatId, p_note: note }),
  );
  if (r.ok) copyChatsSoon();
  return r.ok ? { ok: true, note: r.value.note ?? "" } : r;
}

// ---- block and report ---------------------------------------------------------------------------

export async function blockHousehold(householdId: string): Promise<Done> {
  const r = await attempt(() => call(rpc, "block_household", { p_household_id: householdId }));
  if (r.ok) copyChatsSoon();
  return r.ok ? { ok: true } : r;
}

export async function unblockHousehold(householdId: string): Promise<Done> {
  const r = await attempt(() => call(rpc, "unblock_household", { p_household_id: householdId }));
  if (r.ok) copyChatsSoon();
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
  kind: ReportKind;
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
  if (r.ok && queuesCheck("report_household")) runAfterSave();
  if (r.ok && input.block) copyChatsSoon();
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
    if (!connection)
      return fail("space_auth", accountShut("Your gallery is unavailable right now."));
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
    if (!connection)
      return fail("space_auth", accountShut("Your gallery is unavailable right now."));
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
    if (!connection)
      return fail("space_auth", accountShut("Your gallery is unavailable right now."));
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
