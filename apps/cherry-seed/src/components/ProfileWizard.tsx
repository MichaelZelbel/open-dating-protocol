import { appName } from "@/config/settings";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SignInForm, SignUpForm } from "@/components/AccountForms";
import { GenderPicker } from "@/components/GenderPicker";
import { IntimateTagsEditor } from "@/components/IntimateTagsEditor";
import { ListingCard } from "@/components/ListingCard";
import { ProfileSharingEditor, SharingLoading } from "@/components/ProfileSharingEditor";
import { TagPicker } from "@/components/TagPicker";
import {
  BOUNDARY_LIMIT,
  BOUNDARY_MAX_LENGTH,
  withBoundary,
  withOwnInterest,
} from "@/components/own-words";
import {
  MAX_GALLERY_IMAGES,
  MAX_GALLERY_VIDEOS,
  readGallery,
  releaseGallery,
  saveGallery,
  videoDurationMs,
  videoPoster,
  type GalleryImage,
  type GalleryVideo,
  type GallerySnapshot,
} from "@/lib/open-dating/gallery";
import {
  fromRecordKind,
  leadsFromNew,
  makeMainPicture,
  setKindOfNewPicture,
  type MainTarget,
} from "@/lib/open-dating/main-picture";
import { SpaceError } from "@/lib/open-dating/space";
import { readMediaDraft, writeMediaDraft } from "@/lib/open-dating/draft-media";
import { squareOrFail, type PictureKind } from "@/lib/cherishly/api";
import { DRAFT_KEY, readPictureDraft, writePictureDraft } from "@/lib/draft";
import {
  discardForeignDrafts,
  draftsAreForeign,
  stampDrafts,
} from "@/lib/cherishly/local-leftovers";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import { memberMessage } from "@/lib/member-error";
import { useProfileLinked } from "@/lib/cherishly/use-profile-link";
import { useDraftOwner } from "@/lib/cherishly/use-draft-owner";
import { ALL_PLACES, OPEN_TO_LABEL, PLACE_LABEL, openToText } from "@/lib/format";
import {
  draftFromGenders,
  genderDraftError,
  gendersFromDraft,
  noGenders,
  type GenderDraft,
} from "@/lib/genders";
import {
  ANOTHER_WORD,
  COUPLE_MIX_LABEL,
  MASSAGE_TANTRA_NOTE,
  isPlain,
  MEET_PEOPLE,
  WORD_GROUPS,
  joinList,
  normMeet,
  ownBoundaryClash,
} from "@/protocol/matching";
import { householdOfPerson, openToChoices, profileOf, realDisplayName } from "@/protocol/ops";
import { isLive } from "@/protocol/rules";
import type {
  CoupleMix,
  Household,
  HouseholdKind,
  Listing,
  ListingWhen,
  Meet,
  OpenTo,
  Place,
} from "@/protocol/types";
import { useDemo } from "@/state/demo";

// Creating a profile is a wizard, one question per screen (/profile/new). Changing it later is the
// same questions on one page, every stored value already filled in, saved in one go (/profile).
// An account has one profile (2026-11-16).

// ---- the draft, kept in this browser while creating (essential: it is what you typed) ----------

type PersonDraft = {
  name: string;
  genders: GenderDraft;
  age?: string;
  /** a partner already in the account (the editor) */
  id?: string;
  /** has a login of their own: their details are theirs, and only they can leave */
  joined?: boolean;
  tags?: string[];
  interests?: string[];
  tagEdits?: boolean;
};

type Draft = {
  kind: HouseholdKind | null;
  me: PersonDraft;
  partners: PersonDraft[];
  meet: Meet[];
  couple_mix: CoupleMix[];
  open_to: OpenTo[];
  where: Place[];
  city: string;
  /** the distance as typed: it becomes a number (`kmOf`) only when the profile is saved */
  radius: string;
  other_vr: string;
  game: string;
  when: "open" | "window";
  from: string;
  to: string;
  headline: string;
  note: string;
  boundaries: string[];
  about: string;
  home_base: string;
  noteMoved: boolean;
};

const EMPTY: Draft = {
  kind: null,
  me: { name: "", genders: noGenders() },
  partners: [],
  meet: [],
  couple_mix: [],
  open_to: [],
  where: [],
  city: "",
  radius: "30",
  other_vr: "",
  game: "",
  when: "open",
  from: "",
  to: "",
  headline: "",
  note: "",
  boundaries: [],
  about: "",
  home_base: "",
  // a legacy profile's own text, moved into "About you" when the account has none; see fromAccount
  noteMoved: false,
};

// The picture: a new one made square in the browser, or the one the account has.
type PictureDraft = {
  /** a new picture waiting to be saved */
  blob: Blob | null;
  /** what the preview shows */
  url: string;
  kind: PictureKind;
  /** the account's stored picture is to go */
  remove: boolean;
  /** the first new picture was chosen from the gallery as the main one */
  promote?: boolean;
};

const NO_PICTURE: PictureDraft = { blob: null, url: "", kind: "photo", remove: false };

function fixPerson(p: PersonDraft): PersonDraft {
  if (p.genders && typeof p.genders === "object")
    return { ...p, genders: { ...noGenders(), ...p.genders } };
  const old = p as unknown as { gender?: string | null; word?: string };
  const word = (old.word ?? "").trim();
  const plain: Record<string, string> = { woman: "Woman", man: "Man", nonbinary: "Non-binary" };
  const genders =
    old.gender === "other" || word
      ? draftFromGenders(word ? [word] : [])
      : draftFromGenders(old.gender && plain[old.gender] ? [plain[old.gender] as string] : []);
  return { ...p, name: p.name ?? "", genders };
}

function readDraft(): { draft: Draft; step: number; stepId?: StepId } | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { draft?: Partial<Draft>; step?: number; stepId?: StepId };
    const d: Draft = { ...EMPTY, ...(v.draft ?? {}) };
    // a draft kept by an older version: its group choices become exact words
    d.me = fixPerson(d.me);
    d.partners = (d.partners ?? []).map(fixPerson);
    d.meet = (d.meet ?? []).map(normMeet).filter((m): m is string => m !== null);
    d.radius = String(d.radius);
    return {
      draft: d,
      step: Math.max(0, Number(v.step) || 0),
      ...(v.stepId ? { stepId: v.stepId } : {}),
    };
  } catch {
    return null;
  }
}

function writeDraft(draft: Draft, step: number, stepId: StepId) {
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ draft, step, stepId }));
  } catch {
    // storage blocked: the wizard still works, it just forgets on reload
  }
}

function clearDraft() {
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    // nothing to clear
  }
  writePictureDraft(null);
}

function fromListing(l: Listing, base: Draft): Draft {
  const local = (iso: string) => localInput(new Date(iso));
  return {
    ...base,
    meet: l.meet,
    couple_mix: l.couple_mix ?? [],
    open_to: l.open_to,
    where: l.where,
    city: l.city ?? "",
    radius: String(l.radius_km ?? 30),
    other_vr: l.other_vr ?? "",
    game: l.game ?? "",
    when: l.when.kind === "window" ? "window" : "open",
    from: l.when.kind === "window" ? local(l.when.from) : "",
    to: l.when.kind === "window" ? local(l.when.to) : "",
    boundaries: l.boundaries,
  };
}

// Everything the account and its profile say now, as the editor holds it.
function fromAccount(h: Household, l: Listing, personId: string): Draft {
  const self = h.people.find((p) => p.id === personId);
  const about = h.about?.trim() ?? "";
  const legacy = !about && l.note ? l.note : "";
  return fromListing(l, {
    ...EMPTY,
    kind: h.kind,
    me: {
      name: self?.name ?? "",
      genders: draftFromGenders(self?.genders),
      tags: self?.tags ?? [],
      interests: self?.interests ?? [],
    },
    partners: h.people
      .filter((p) => p.id !== personId)
      .map((p) => ({
        id: p.id,
        name: p.name,
        genders: draftFromGenders(p.genders),
        age: p.age ? String(p.age) : "",
        joined: p.joined,
        tags: p.tags ?? [],
        interests: p.interests,
      })),
    about: about || legacy,
    noteMoved: Boolean(legacy),
    home_base: h.home_base ?? "",
  });
}

function pictureOf(h: Household): PictureDraft {
  return {
    blob: null,
    url: h.picture,
    kind: h.picture_kind === "none" ? "photo" : h.picture_kind,
    remove: false,
  };
}

function galleryFailure(cause: unknown): string {
  if (cause instanceof SpaceError) {
    console.error("Gallery server refused save", { status: cause.status, code: cause.code });
    if (cause.status === 401 || cause.status === 403)
      return "Your sign-in needs a refresh. Reload this page and try again.";
    if (cause.status === 413) return "That file is too large. Choose a smaller photo or video.";
    if (cause.status === 429)
      return "Too many tries in a short time. Wait a minute, then save again.";
    return "The gallery could not accept that change. Try again in a moment.";
  }
  console.error("Gallery save failed", cause);
  return memberMessage(cause, "Your gallery could not be saved. Try again in a moment.");
}

function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The distance as typed, in whole kilometres; null when it is not a number from 1 to 500. */
function kmOf(typed: string): number | null {
  const km = Math.round(Number(typed));
  return typed.trim() && km >= 1 && km <= 500 ? km : null;
}

/** A partner's age as typed; the database takes whole numbers from 18 to 120. */
function ageFits(typed: string): boolean {
  const age = Number(typed);
  return Number.isInteger(age) && age >= 18 && age <= 120;
}

/** What is missing in one part, in plain words, and the field it is about when there is one. */
type Problem = { text: string; field?: string | undefined };

/** Moves the focus to a field, opening the closed part it is in. False when it is not there. */
function focusOn(id: string): boolean {
  const field = document.getElementById(id);
  if (!field) return false;
  for (let d = field.closest("details"); d; d = d.parentElement?.closest("details") ?? null)
    d.open = true;
  // a save button that is off (an answer is missing first) cannot take the focus: its panel can
  const target = field.matches(":disabled")
    ? (field.closest("fieldset")?.querySelector<HTMLElement>("input, select") ?? field)
    : field;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
}

/** The answers as one text, to see whether anything differs from what was loaded. */
const answersOf = (draft: Draft) =>
  JSON.stringify(draft, (key, value: unknown) => (key === "tagEdits" ? undefined : value));

const sameItems = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

// Going to another page of the app with changes that are not saved: asked once, in the browser's
// own window, which the keyboard and a screen reader know. Closing the tab asks in its own words.
const askBeforeLeaving = ({
  current,
  next,
}: {
  current: { pathname: string };
  next: { pathname: string };
}) =>
  current.pathname !== next.pathname &&
  !window.confirm("Your changes are not saved yet. Leave this page without saving them?");

// The database wants a headline of 3 to 80 characters; the person is never asked for one.
function autoHeadline(open: OpenTo[]): string {
  const text = openToText(open).trim();
  const out = text.length >= 3 ? text : "Hello";
  return out.length > 80 ? `${out.slice(0, 77)}...` : out;
}

// A headline someone wrote earlier stays; one that was made from "open to" is made again.
function keepHeadline(l: Listing | null | undefined): string | undefined {
  if (!l) return undefined;
  return l.headline === autoHeadline(l.open_to) ? undefined : l.headline;
}

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });
}

// ---- copy ---------------------------------------------------------------------------------------

const KIND_TILES: { kind: HouseholdKind; label: string; img: string; alt: string }[] = [
  { kind: "single", label: "Just me", img: "/images/people/kit.webp", alt: "One person" },
  { kind: "couple", label: "Us, a couple", img: "/images/people/sam-alex.webp", alt: "Two people" },
  {
    kind: "group",
    label: "Us, a group",
    img: "/images/people/ade-lina-mo.webp",
    alt: "Three people",
  },
];

const MIXES: CoupleMix[] = ["woman_man", "two_women", "two_men"];

const OPEN_HINT: Partial<Record<OpenTo, string>> = {
  social: "Drinks and a chat first, then see.",
  soft_swap: "Everything except sex with the other partner.",
  full_swap: "Including sex with the other partner.",
  same_room: "Together, in one room.",
  invite_single: "A single person joins the two or more of you.",
  meet_couple: "You, with a couple.",
  group_fun: "You, with a group.",
  massage_tantra: MASSAGE_TANTRA_NOTE,
};

const SUGGESTIONS = [
  "talk first",
  "no photos",
  "voice on",
  "mute-friendly",
  "same room",
  "soft swap at most",
  "full swap",
  "Massage only",
  "Clothed",
  "Nude is fine",
  "Tantra practice, not sex",
];

const PICTURE_KINDS: { id: PictureKind; label: string }[] = [
  { id: "photo", label: "A photo" },
  { id: "avatar", label: "An avatar" },
  { id: "game_character", label: "A game character" },
];

type StepId =
  "who" | "meet" | "open" | "where" | "when" | "picture" | "tags" | "sharing" | "words" | "account";

const STEP_TITLE: Record<StepId, string> = {
  who: "Who is this profile for?",
  meet: "Who would you like to meet?",
  open: "What are you open to?",
  where: "Where?",
  when: "When?",
  picture: "Your gallery",
  tags: "What do you love?",
  sharing: "Where your profile appears",
  words: "Your words",
  account: "Your sign-in",
};

// In the editor every question is a section of one page.
const SECTION_TITLE: Record<StepId, string> = {
  who: "Who is in your profile",
  picture: "Gallery",
  meet: "Who you would like to meet",
  open: "What you are open to",
  where: "Where",
  when: "When",
  tags: "What do you love?",
  sharing: "Where your profile appears",
  words: "Your words",
  account: "Your sign-in",
};

const EDIT_SECTIONS: StepId[] = [
  "who",
  "sharing",
  "picture",
  "tags",
  "meet",
  "open",
  "where",
  "when",
  "words",
];

function tagInput(person: PersonDraft) {
  return person.tagEdits ? { tags: person.tags ?? [], interests: person.interests ?? [] } : {};
}

/** The draft with a person's public tags changed; -1 is the person who is signed in. */
function withTags(
  draft: Draft,
  index: number,
  value: { tags: string[]; interests: string[] },
): Draft {
  if (index < 0) return { ...draft, me: { ...draft.me, ...value, tagEdits: true } };
  return {
    ...draft,
    partners: draft.partners.map((person, i) =>
      i === index ? { ...person, ...value, tagEdits: true } : person,
    ),
  };
}

function wizardSteps(hasHousehold: boolean, needsAccount: boolean): StepId[] {
  const steps: StepId[] = ["meet", "open", "where", "when", "picture", "tags", "words"];
  if (!hasHousehold) steps.unshift("who");
  if (needsAccount) steps.push("account");
  return steps;
}

// ---- the wizard and the editor ------------------------------------------------------------------

/** `waiting`: the editor only stands there until the profile was read anew, so it asks for nothing yet. */
export function ProfileWizard({
  mode,
  waiting = false,
}: {
  mode: "create" | "edit";
  waiting?: boolean;
}) {
  const editMode = mode === "edit";
  const { state, now, me, ready, finish, run, reload, notify } = useDemo();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [pic, setPic] = useState<PictureDraft>(NO_PICTURE);
  const [extraImages, setExtraImages] = useState<File[]>([]);
  const [videos, setVideos] = useState<File[]>([]);
  const [savedImages, setSavedImages] = useState<GalleryImage[]>([]);
  const [savedVideos, setSavedVideos] = useState<GalleryVideo[]>([]);
  const [galleryOriginal, setGalleryOriginal] = useState<GallerySnapshot | null>(null);
  const [galleryReady, setGalleryReady] = useState(!editMode);
  const [galleryError, setGalleryError] = useState("");
  const [galleryReload, setGalleryReload] = useState(0);
  const [mediaReady, setMediaReady] = useState(false);
  const mediaDraftCleared = useRef(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [errorAt, setErrorAt] = useState<StepId | null>(null);
  const [errorField, setErrorField] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [haveAccount, setHaveAccount] = useState(false);
  // the boundary and the interest being typed: saved with the rest, "Add" pressed or not
  const [custom, setCustom] = useState("");
  const [customNotice, setCustomNotice] = useState("");
  const [tagWord, setTagWord] = useState("");
  const [tagPerson, setTagPerson] = useState(-1);
  const [showing, setShowing] = useState(false);
  // The two privacy panels have save buttons of their own; here is known whether one is waiting.
  const [unsaved, setUnsaved] = useState({ sharing: false, intimate: false });
  const sharingUnsaved = useCallback(
    (sharing: boolean) => setUnsaved((now) => ({ ...now, sharing })),
    [],
  );
  const intimateUnsaved = useCallback(
    (intimate: boolean) => setUnsaved((now) => ({ ...now, intimate })),
    [],
  );
  // what the editor was filled with, to know whether anything was changed since
  const start = useRef<{ answers: string; kind: PictureKind } | null>(null);
  const startMedia = useRef<{ images: File[]; videos: File[] }>({ images: [], videos: [] });
  const heading = useRef<HTMLHeadingElement>(null);
  const tagBaseline = useRef<Record<string, { tags: string[]; interests: string[] }>>({});
  // This page created the profile already, and only its gallery failed: the button on the last
  // step then saves the gallery again, never a second profile (an account has one).
  const [created, setCreated] = useState(false);
  // ... and what was typed under "About you" did not reach the server either, so it goes first
  const [wordsLeft, setWordsLeft] = useState(false);

  // The account is known once `ready`; a draft another account made is dropped, never shown.
  // The login's own id, which stays the same when an invite is accepted (the person's id does not).
  const login = useLoginId();
  const profileLinked = useProfileLinked(editMode ? me?.household_id : null);
  const accountId = login ?? null;
  const known = ready && login !== undefined;
  // Signed out (or switched) while this page is open: the state in memory is that account's, so it is
  // wiped and not written again.
  const { stale } = useDraftOwner(accountId, loaded && mediaReady, () => {
    setCreated(false);
    setWordsLeft(false);
    setDraft(EMPTY);
    setPic(NO_PICTURE);
    setExtraImages([]);
    setVideos([]);
    setStepIndex(0);
  });
  const mediaRead = useRef(false);
  useEffect(() => {
    if (!known || mediaRead.current) return;
    mediaRead.current = true;
    void discardForeignDrafts(accountId)
      .then((dropped) => (dropped ? null : readMediaDraft()))
      .then((saved) => {
        if (saved) {
          startMedia.current = saved;
          setExtraImages(saved.images);
          setVideos(saved.videos);
        }
        setMediaReady(true);
      })
      .catch(() => setMediaReady(true));
  }, [known, accountId]);
  useEffect(() => {
    if (!mediaReady || stale) return;
    if (extraImages.length || videos.length) mediaDraftCleared.current = false;
    if (extraImages.length || videos.length) stampDrafts(accountId);
    if (!mediaDraftCleared.current)
      void writeMediaDraft(
        extraImages.length || videos.length ? { images: extraImages, videos } : null,
      ).catch(() => {});
  }, [extraImages, videos, mediaReady, accountId, stale]);

  const myHousehold = state && me ? householdOfPerson(state, me.person_id) : null;
  const profile = state && myHousehold ? profileOf(state, myHousehold.id) : null;
  // the profile being changed: only in the editor
  const editing = editMode ? profile : null;
  const steps = useMemo(
    () => (editMode ? EDIT_SECTIONS : wizardSteps(Boolean(myHousehold), ready && !me)),
    [editMode, myHousehold, ready, me],
  );

  // A hidden profile has its gallery too, and so has one whose account is only made with the next save.
  const galleryOf = editMode && !waiting ? myHousehold?.id : undefined;
  useEffect(() => {
    if (!galleryOf) return;
    let alive = true;
    let views: { images: GalleryImage[]; videos: GalleryVideo[] } | null = null;
    setGalleryReady(false);
    setGalleryError("");
    void readGallery()
      .then((gallery) => {
        if (!alive) {
          releaseGallery(gallery.images, gallery.videos);
          return;
        }
        views = gallery;
        setGalleryOriginal(gallery.snapshot);
        setSavedImages(gallery.images);
        setSavedVideos(gallery.videos);
        setGalleryReady(true);
      })
      .catch((cause: unknown) => {
        if (alive)
          setGalleryError(memberMessage(cause, "Your gallery could not be loaded. Try again."));
      });
    return () => {
      alive = false;
      if (views) releaseGallery(views.images, views.videos);
    };
  }, [galleryOf, galleryReload]);

  // start from what the account says (the editor), or from the draft kept in this browser
  useEffect(() => {
    if (loaded) return;
    if (editMode) {
      if (!state || !ready || !me) return;
      if (myHousehold && profile) {
        tagBaseline.current = Object.fromEntries(
          myHousehold.people.map((person) => [
            person.id,
            { tags: person.tags ?? [], interests: person.interests },
          ]),
        );
        const now = fromAccount(myHousehold, profile, me.person_id);
        const picture = pictureOf(myHousehold);
        start.current = { answers: answersOf(now), kind: picture.kind };
        setDraft(now);
        setPic(picture);
      }
      setLoaded(true);
      return;
    }
    if (!known) return;
    // a draft another account made is not read (and is removed)
    const foreign = draftsAreForeign(accountId);
    if (foreign) void discardForeignDrafts(accountId);
    const saved = foreign ? null : readDraft();
    if (saved) {
      setDraft(saved.draft);
      const previous = steps.filter((step) => step !== "tags");
      const stepId = saved.stepId ?? previous[Math.min(saved.step, previous.length - 1)];
      const restored = stepId === "account" && me ? "words" : stepId;
      setStepIndex(restored ? Math.max(0, steps.indexOf(restored)) : 0);
    }
    const stored = foreign ? null : readPictureDraft();
    if (stored) {
      void fetch(stored.url)
        .then((r) => r.blob())
        .then((blob) => setPic({ blob, url: stored.url, kind: stored.kind, remove: false }))
        .catch(() => writePictureDraft(null));
    }
    setLoaded(true);
  }, [loaded, editMode, state, ready, me, myHousehold, profile, steps, accountId, known]);

  useEffect(() => {
    const current = steps[Math.min(stepIndex, steps.length - 1)];
    if (loaded && !editMode && current && !stale) {
      stampDrafts(accountId);
      writeDraft(draft, stepIndex, current);
    }
  }, [draft, stepIndex, steps, loaded, editMode, accountId, stale]);

  // An account without a profile yet (rare: its people are there already): "About you" and home
  // base start with what the account says.
  const seeded = useRef(false);
  useEffect(() => {
    if (editMode || !loaded || !ready || seeded.current) return;
    seeded.current = true;
    if (!myHousehold) return;
    const self = myHousehold.people.find((person) => person.id === me?.person_id);
    if (self)
      tagBaseline.current = { [self.id]: { tags: self.tags ?? [], interests: self.interests } };
    setDraft((d) => ({
      ...d,
      me: d.me.tagEdits
        ? d.me
        : { ...d.me, tags: self?.tags ?? [], interests: self?.interests ?? [] },
      about: d.about.trim() ? d.about : (myHousehold.about ?? ""),
      home_base: d.home_base.trim() ? d.home_base : (myHousehold.home_base ?? ""),
    }));
  }, [editMode, loaded, ready, myHousehold, me?.person_id]);

  const index = Math.min(stepIndex, steps.length - 1);
  const step = steps[index] as StepId;
  const kind: HouseholdKind = (editMode ? draft.kind : myHousehold?.kind) ?? draft.kind ?? "single";
  const choices = openToChoices(kind, draft.meet, state?.choices?.open_to);
  const plain = isPlain(state?.choices?.open_to);
  // No massage, nudity or swap words where the instance offers nothing about dating.
  const suggestions = plain ? SUGGESTIONS.slice(0, 4) : SUGGESTIONS;
  const hiddenBoundaries: string[] = plain ? SUGGESTIONS.slice(4) : [];
  const everyone = MEET_PEOPLE.every((m) => draft.meet.includes(m));
  // Values the profile holds that the instance no longer offers stay on it, unseen, when it is saved.
  const heldValues = editMode
    ? (profile?.open_to ?? []).filter(
        (o) => !choices.includes(o) && openToChoices(kind, draft.meet).includes(o),
      )
    : [];
  const openTo = [...draft.open_to.filter((o) => choices.includes(o)), ...heldValues];
  const openToName = (o: OpenTo) =>
    o === "friendship" && state?.choices?.purpose_word
      ? state.choices.purpose_word.charAt(0).toUpperCase() + state.choices.purpose_word.slice(1)
      : OPEN_TO_LABEL[o];
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const tagPartners =
    (!myHousehold || editMode) && kind !== "single"
      ? draft.partners.flatMap((person, index) => (person.joined ? [] : [{ person, index }]))
      : [];
  const selectedPartner = tagPartners.find((entry) => entry.index === tagPerson);
  const selectedTagPerson = selectedPartner?.person ?? draft.me;
  const anyTagSelections = [draft.me, ...tagPartners.map(({ person }) => person)].some(
    (person) => person.tags?.length || person.interests?.length,
  );

  // An interest typed for the chosen person and not added yet belongs to that person.
  const typedInterest = withOwnInterest(
    { tags: selectedTagPerson.tags ?? [], interests: selectedTagPerson.interests ?? [] },
    tagWord,
    Boolean(me),
  );
  const tagged: Draft =
    typedInterest.ok && tagWord.trim()
      ? withTags(draft, selectedPartner?.index ?? -1, typedInterest.value)
      : draft;
  const savedBoundaries = draft.boundaries.filter((b) => !hiddenBoundaries.includes(b));
  const typedBoundary = withBoundary(savedBoundaries, custom);
  // what a save sends: the answers, with the words that are typed but not added yet
  const full: Draft = {
    ...tagged,
    boundaries: typedBoundary.ok ? typedBoundary.value : savedBoundaries,
  };

  // Changes that a save has not taken yet. While creating, everything is kept in this browser.
  const changed =
    editMode &&
    loaded &&
    !stale &&
    Boolean(me && start.current) &&
    (answersOf(draft) !== start.current?.answers ||
      Boolean(custom.trim() || tagWord.trim()) ||
      unsaved.sharing ||
      unsaved.intimate ||
      Boolean(pic.blob || pic.remove || pic.promote) ||
      pic.kind !== start.current?.kind ||
      !sameItems(extraImages, startMedia.current.images) ||
      !sameItems(videos, startMedia.current.videos) ||
      Boolean(
        galleryReady &&
        galleryOriginal &&
        !(
          sameItems(
            savedImages.map((item) => item.record),
            galleryOriginal.images,
          ) &&
          sameItems(
            savedVideos.map((item) => item.record),
            galleryOriginal.videos,
          )
        ),
      ));
  useBlocker({ shouldBlockFn: askBeforeLeaving, disabled: !changed });

  // "Save that panel first" is done with once the panel was saved.
  useEffect(() => {
    if (
      (errorField === "save-sharing" && !unsaved.sharing) ||
      (errorField === "save-intimate" && !unsaved.intimate)
    ) {
      setError("");
      setErrorAt(null);
      setErrorField(null);
    }
  }, [errorField, unsaved]);

  const go = (i: number) => {
    setError("");
    setErrorAt(null);
    setErrorField(null);
    setStepIndex(i);
    window.requestAnimationFrame(() => heading.current?.focus());
  };

  // what is missing in this part, in plain words
  const problem = (s: StepId): Problem | null => {
    const says = (text: string, field?: string): Problem => ({ text, field });
    switch (s) {
      case "who": {
        if (!draft.kind) return says("Choose who is coming.");
        if (!me && !draft.me.name.trim()) return says("Tell us your first name.", "me-name");
        const joined = draft.partners.filter((p) => p.joined);
        if (joined.length && draft.kind === "single")
          return says(
            `${joinList(joined.map((p) => p.name))} ${joined.length === 1 ? "has" : "have"} a login of their own, so the profile cannot be just you. Only they can leave it, by deleting their account.`,
          );
        if (draft.kind === "couple" && draft.partners.length !== 1)
          return says("A couple is you and one partner.");
        const editable = draft.kind === "single" ? [] : draft.partners.filter((p) => !p.joined);
        const nameless = editable.find((p) => !p.name.trim());
        if (nameless)
          return says("Every partner needs a name.", `partner-${draft.partners.indexOf(nameless)}`);
        const wrongAge = editable.find((p) => p.age?.trim() && !ageFits(p.age));
        if (wrongAge)
          return says(
            `Check the age of ${wrongAge.name.trim()}. It can be 18 to 120. Everyone on ${appName()} is 18 or older.`,
            `partner-age-${draft.partners.indexOf(wrongAge)}`,
          );
        const people = [draft.me, ...editable];
        for (const p of people) {
          const bad = genderDraftError(p.genders);
          if (bad) return says(people.length > 1 ? `Say what each of you is. ${bad}` : bad);
        }
        return null;
      }
      case "meet":
        return draft.meet.length ? null : says("Choose at least one.");
      case "open":
        return openTo.length ? null : says("Choose at least one.");
      case "where":
        if (!draft.where.length) return says("Choose at least one place.");
        if (draft.where.includes("in_person") && !draft.city.trim())
          return says("Meeting in person needs a city.", "city");
        if (draft.where.includes("in_person") && kmOf(draft.radius) === null)
          return says("How far would you go? Write a number of km from 1 to 500.", "radius");
        if (draft.where.includes("other_vr") && !draft.other_vr.trim())
          return says("Name the other VR world.", "other_vr");
        if (draft.where.includes("game") && !draft.game.trim())
          return says("Say which game, and which server or world.", "game");
        return null;
      case "when":
        if (draft.when === "window") {
          const f = new Date(draft.from);
          const t = new Date(draft.to);
          if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f)
            return says("A window needs a start and a later end.", "from");
          if (t <= now) return says("That window has already ended.", "to");
        }
        return null;
      case "tags":
        if (!typedInterest.ok && !typedInterest.already)
          return says(typedInterest.notice, "own-word");
        return unsaved.intimate
          ? says(
              `You changed your intimate tags but did not save them. Press Save intimate settings, then ${editMode ? "Save my profile" : "Next"}.`,
              "save-intimate",
            )
          : null;
      case "sharing":
        return unsaved.sharing
          ? says(
              "You changed where your profile appears but did not save it. Press Save sharing choices, then Save my profile.",
              "save-sharing",
            )
          : null;
      case "words": {
        if (!typedBoundary.ok && !typedBoundary.already)
          return says(typedBoundary.notice, "custom");
        const clash = ownBoundaryClash(full.boundaries);
        return clash ? says(clash) : null;
      }
      default:
        return null;
    }
  };

  // Says what is wrong and brings the person to it: to the field, or else to the part it is in.
  const showProblem = (s: StepId, p: Problem) => {
    const { field } = p;
    if (!editMode) go(steps.indexOf(s));
    setError(p.text);
    setErrorField(field ?? null);
    if (editMode) setErrorAt(s);
    window.requestAnimationFrame(() => {
      if ((field && focusOn(field)) || !editMode) return;
      document.getElementById(`sec-${s}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const when: ListingWhen =
    draft.when === "window" && draft.from && draft.to
      ? {
          kind: "window",
          from: new Date(draft.from).toISOString(),
          to: new Date(draft.to).toISOString(),
        }
      : { kind: "open" };

  const listingInput = () => ({
    meet: draft.meet,
    ...(draft.meet.includes("couples") && draft.couple_mix.length
      ? { couple_mix: draft.couple_mix }
      : {}),
    open_to: openTo,
    where: draft.where,
    ...(draft.where.includes("in_person")
      ? { city: draft.city.trim(), radius_km: kmOf(draft.radius) ?? undefined }
      : {}),
    ...(draft.where.includes("other_vr") ? { other_vr: draft.other_vr.trim() } : {}),
    ...(draft.where.includes("game") ? { game: draft.game.trim() } : {}),
    // Dating apps have no headline; the database still wants one, so it is made from what the
    // person is open to. A profile that is being changed keeps the headline it already has.
    headline: keepHeadline(editing) ?? autoHeadline(openTo),
    // The one "About you" text lives on the account. A profile's own older note stays as it was,
    // unless it was moved into "About you" because the account had no text yet.
    note: editing && !draft.noteMoved ? editing.note : "",
    boundaries: full.boundaries,
    when,
  });

  // Who is in the account, "about" and home base: a new account takes them, and so does the editor.
  const householdInput = () => ({
    kind: draft.kind ?? ("single" as const),
    me: { genders: gendersFromDraft(draft.me.genders), ...tagInput(full.me) },
    partners:
      draft.kind === "single"
        ? []
        : full.partners.map((p) => ({
            ...(p.id ? { id: p.id } : {}),
            name: p.name.trim(),
            genders: gendersFromDraft(p.genders),
            ...(p.age?.trim() ? { age: Number(p.age) } : {}),
            ...(!p.joined ? tagInput(p) : {}),
          })),
    about: draft.about.trim(),
    home_base: draft.home_base.trim(),
  });

  const submit = async () => {
    setError("");
    setErrorAt(null);
    setErrorField(null);
    if (mediaBusy)
      return showProblem("picture", {
        text: "Wait for your picture or video to finish preparing.",
      });
    for (const s of steps.filter((x) => x !== "account")) {
      const p = problem(s);
      if (p) return showProblem(s, p);
    }
    if (editMode && !galleryReady)
      return showProblem("picture", {
        text: galleryError || "Your gallery is still loading. Try again in a moment.",
      });
    const imageCount =
      (editMode ? savedImages.length : 0) -
      (pic.remove && editMode && savedImages.length ? 1 : 0) +
      (pic.blob && (!editMode || !savedImages.length) ? 1 : 0) +
      extraImages.length;
    if (
      imageCount > MAX_GALLERY_IMAGES ||
      (editMode ? savedVideos.length : 0) + videos.length > MAX_GALLERY_VIDEOS
    )
      return showProblem("picture", {
        text: "Your gallery is full. Remove something before adding more.",
      });
    if (videos.length + (editMode ? savedVideos.length : 0) && !imageCount)
      return showProblem("picture", { text: "Keep a picture with your videos." });
    setBusy(true);
    const before = myHousehold;
    // the profile was created on an earlier press and only its gallery is left to save
    if (editMode || !created) {
      const res = await finish({
        listing: listingInput(),
        ...(editing ? { edit_listing_id: editing.id } : {}),
        ...(editing || !before ? { household: householdInput() } : {}),
        ...(!editing && before && full.me.tagEdits ? { self_tags: tagInput(full.me) } : {}),
        ...(before &&
        (full.me.tagEdits || tagPartners.some(({ index }) => full.partners[index]?.tagEdits))
          ? { tag_baseline: tagBaseline.current }
          : {}),
      });
      if (!res.ok) {
        setBusy(false);
        if (editMode) {
          setError(res.error);
          setErrorAt(null);
          return;
        }
        // The account has its profile already (made in another tab, or by its assistant): this
        // one is not made, and the person goes to the one there is. Pictures and videos chosen
        // here stay in this browser, and the editor offers them to save.
        if (res.code === "has_profile") {
          notify(res.error, "stays");
          void navigate({ to: "/profile", replace: true });
          return;
        }
        return setError(res.error);
      }
      if (!editMode) setCreated(true);
      // the typed words are in the profile now
      setDraft(full);
      setCustom("");
      setTagWord("");
      if (start.current) start.current = { ...start.current, answers: answersOf(full) };
    }
    // an account that was there before the profile keeps its words through updateProfile
    if (!editMode && before && (!created || wordsLeft)) {
      const about = draft.about.trim();
      const base = draft.home_base.trim();
      if (about !== (before.about ?? "").trim() || base !== (before.home_base ?? "")) {
        const asked = run({ type: "updateProfile", about, home_base: base });
        const answer = asked.ok ? await asked.answer : asked;
        setWordsLeft(!answer.ok);
        if (!answer.ok) {
          setBusy(false);
          return setError(
            "Your profile is made, but what you wrote about yourself was not saved. It is still here: press Save again.",
          );
        }
      }
    }
    let gallerySaveError: string | null = null;
    try {
      await saveGallery({
        ...(editMode && galleryOriginal
          ? { original: galleryOriginal, images: savedImages, videos: savedVideos }
          : {}),
        lead: { blob: pic.blob, remove: pic.remove, kind: pic.kind, promote: pic.promote === true },
        newImages: extraImages,
        newVideos: videos,
      });
      mediaDraftCleared.current = true;
      startMedia.current = { images: [], videos: [] };
      setExtraImages([]);
      setVideos([]);
      // the promoted new picture is saved now; the next load starts from the saved record
      setPic((current) => (current.promote ? { ...current, promote: false } : current));
      await writeMediaDraft(null);
      if (editMode) setGalleryReload((value) => value + 1);
    } catch (cause) {
      gallerySaveError = galleryFailure(cause);
    }
    if (
      !gallerySaveError &&
      (pic.blob ||
        pic.remove ||
        pic.promote ||
        extraImages.length ||
        videos.length ||
        (galleryOriginal && savedImages[0]?.record !== galleryOriginal.images[0]) ||
        (before && pic.kind !== before.picture_kind))
    )
      await reload();
    setBusy(false);
    if (editMode) {
      notify(
        gallerySaveError
          ? `Your profile text was saved, but the gallery was not: ${gallerySaveError}`
          : "Your profile is saved.",
        gallerySaveError ? "stays" : "short",
      );
      if (!gallerySaveError) setLoaded(false);
      return;
    }
    if (!gallerySaveError) clearDraft();
    notify(
      gallerySaveError
        ? `Your profile is made, but its gallery was not saved: ${gallerySaveError} Your files are still here: press Save the gallery again.`
        : "Your profile is on. These are the profiles that fit you.",
      gallerySaveError ? "stays" : "short",
    );
    if (!gallerySaveError) void navigate({ to: "/browse" });
  };

  const next = () => {
    const p = problem(step);
    if (p) {
      setError(p.text);
      setErrorField(p.field ?? null);
      if (p.field) focusOn(p.field);
      return;
    }
    if (step === "words" && me) return void submit();
    // what is typed and not added yet comes along to the next question
    if (step === "tags") {
      setDraft(tagged);
      setTagWord("");
    }
    if (step === "words") {
      setDraft(full);
      setCustom("");
    }
    go(index + 1);
  };

  // a profile for the preview card, as it will look with what is filled in now
  const previewPeople = [draft.me, ...(kind === "single" ? [] : draft.partners)].map((p, i) => ({
    id: i === 0 ? (me?.person_id ?? "pv0") : (p.id ?? `pv${i}`),
    name: i === 0 ? (me?.name ?? (p.name.trim() || "You")) : p.name.trim() || "Partner",
    age: i === 0 ? (me?.age ?? 0) : Number(p.age) || 0,
    genders: gendersFromDraft(p.genders).length ? gendersFromDraft(p.genders) : ["Woman"],
    boundaries: [],
    tags: p.tags ?? [],
    interests: p.interests ?? [],
    joined: i === 0 || Boolean(p.joined),
  }));
  const previewHousehold: Household = {
    id: myHousehold?.id ?? "preview",
    kind,
    display_name: realDisplayName(previewPeople),
    people: previewPeople,
    ...(draft.home_base.trim() ? { home_base: draft.home_base.trim() } : {}),
    about: draft.about.trim() || (editMode ? "" : "A few lines about you."),
    picture: pic.url,
    picture_kind: pic.url ? pic.kind : "none",
    verified: myHousehold?.verified ?? false,
    last_active: now.toISOString(),
  };
  const preview: Listing = {
    id: "preview",
    household_id: previewHousehold.id,
    meet: draft.meet.length ? draft.meet : ["Woman"],
    ...(draft.couple_mix.length ? { couple_mix: draft.couple_mix } : {}),
    open_to: openTo.length ? openTo : [choices[0] ?? "friendship"],
    where: draft.where.length ? draft.where : ["vrchat"],
    ...(draft.where.includes("in_person")
      ? { city: draft.city || "Your city", radius_km: kmOf(draft.radius) ?? 30 }
      : {}),
    ...(draft.other_vr ? { other_vr: draft.other_vr } : {}),
    ...(draft.game ? { game: draft.game } : {}),
    headline:
      keepHeadline(editing) ?? autoHeadline(openTo.length ? openTo : [choices[0] ?? "friendship"]),
    note: editing && !draft.noteMoved ? editing.note : "",
    boundaries: draft.boundaries,
    when,
    status: editing?.status ?? "on",
    posted_via: "person",
    created_at: now.toISOString(),
    last_confirmed_at: now.toISOString(),
  };

  if (!loaded || (editMode && !editing)) {
    const loading = (
      <div className="pl-loading" aria-busy="true">
        <p>{editMode ? "Opening your profile" : "Loading"}&hellip;</p>
      </div>
    );
    return editMode ? (
      loading
    ) : (
      <main id="main" className="pl-page">
        {loading}
      </main>
    );
  }

  const addBoundary = () => {
    setCustomNotice(typedBoundary.ok ? "" : typedBoundary.notice);
    if (!typedBoundary.ok) return;
    set({ boundaries: typedBoundary.value });
    setCustom("");
  };
  const toggleBoundary = (word: string) => {
    if (draft.boundaries.includes(word)) {
      setCustomNotice("");
      return set({ boundaries: draft.boundaries.filter((b) => b !== word) });
    }
    const added = withBoundary(savedBoundaries, word);
    setCustomNotice(added.ok ? "" : added.notice);
    if (added.ok) set({ boundaries: added.value });
  };
  // Hiding the profile and showing it again: said only once the server has it. A refusal is told
  // by `run` itself.
  const show = async (type: "removeListing" | "turnBackOn", listing_id: string, said: string) => {
    const r = run({ type, listing_id });
    if (!r.ok) return notify(r.error, "stays");
    setShowing(true);
    const answer = await r.answer;
    setShowing(false);
    if (answer.ok) notify(said);
  };

  // What each question asks, the same in the wizard and in the editor.
  const body = (s: StepId): ReactNode => {
    switch (s) {
      case "who":
        return (
          <WhoStep
            draft={draft}
            set={set}
            signedInName={me?.name ?? null}
            Heading={editMode ? "h3" : "h2"}
          />
        );
      case "picture":
        return (
          <PictureStep
            pic={pic}
            setPic={(p) => {
              setPic(p);
              if (!editMode) {
                stampDrafts(accountId);
                writePictureDraft(p.blob && p.url ? { url: p.url, kind: p.kind } : null);
              }
            }}
            initials={previewPeople
              .map((p) => p.name.charAt(0).toUpperCase())
              .join("")
              .slice(0, 3)}
            optional={!editMode}
            extraImages={extraImages}
            setExtraImages={setExtraImages}
            videos={videos}
            setVideos={setVideos}
            savedImages={savedImages}
            setSavedImages={setSavedImages}
            savedVideos={savedVideos}
            setSavedVideos={setSavedVideos}
            galleryReady={galleryReady}
            galleryError={galleryError}
            onGalleryRetry={() => setGalleryReload((value) => value + 1)}
            onBusy={setMediaBusy}
          />
        );
      case "meet":
        return (
          <>
            <p className="pl-lede-sm">
              Choose every word of the people you would be glad to see liking your profile. You are
              shown to them, and they to you.
            </p>
            <div
              className="pl-chips pl-chips-lg"
              role="group"
              aria-label="Who you would like to meet"
            >
              <button
                type="button"
                className="pl-chip"
                aria-pressed={everyone}
                onClick={() =>
                  set({
                    meet: everyone
                      ? draft.meet.filter((m) => !MEET_PEOPLE.includes(m))
                      : [...new Set([...draft.meet, ...MEET_PEOPLE])],
                  })
                }
              >
                Anyone
              </button>
            </div>
            {WORD_GROUPS.map((g, gi) => (
              <div
                key={g.label}
                className="pl-word-group"
                role="group"
                aria-labelledby={`meet-group-${g.label}`}
              >
                <p className="pl-group-label" id={`meet-group-${g.label}`}>
                  {g.label}
                </p>
                <div className="pl-chips pl-chips-lg">
                  {[...g.words, ...(gi === 0 ? [ANOTHER_WORD] : [])].map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="pl-chip"
                      aria-pressed={draft.meet.includes(m)}
                      onClick={() => set({ meet: toggle(draft.meet, m) })}
                    >
                      {m === ANOTHER_WORD ? "People using their own word" : m}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="pl-word-group" role="group" aria-labelledby="meet-group-couples">
              <p className="pl-group-label" id="meet-group-couples">
                Couples and groups
              </p>
              <div className="pl-chips pl-chips-lg">
                {(["couples", "groups"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="pl-chip"
                    aria-pressed={draft.meet.includes(m)}
                    onClick={() => set({ meet: toggle(draft.meet, m) })}
                  >
                    {m === "couples" ? "Couples" : "Groups"}
                  </button>
                ))}
              </div>
            </div>
            {draft.meet.includes("couples") ? (
              <fieldset className="pl-fieldset pl-subchoice">
                <legend>Which couples? (optional)</legend>
                <div className="pl-chips">
                  <button
                    type="button"
                    className="pl-chip"
                    aria-pressed={draft.couple_mix.length === 0}
                    onClick={() => set({ couple_mix: [] })}
                  >
                    Any couple
                  </button>
                  {MIXES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className="pl-chip"
                      aria-pressed={draft.couple_mix.includes(c)}
                      onClick={() => set({ couple_mix: toggle(draft.couple_mix, c) })}
                    >
                      {COUPLE_MIX_LABEL[c].charAt(0).toUpperCase() + COUPLE_MIX_LABEL[c].slice(1)}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}
          </>
        );
      case "open":
        return (
          <>
            <p className="pl-lede-sm">
              {kind === "single"
                ? "Only what fits who you chose to meet is here."
                : "For your profile. Only what fits who you chose to meet is here."}
            </p>
            <ul className="pl-options" role="group" aria-label="What you are open to">
              {choices.map((o) => (
                <li key={o}>
                  <button
                    type="button"
                    className="pl-option"
                    aria-pressed={openTo.includes(o)}
                    onClick={() => set({ open_to: toggle(openTo, o) })}
                  >
                    <strong>{openToName(o)}</strong>
                    {OPEN_HINT[o] ? <small>{OPEN_HINT[o]}</small> : null}
                  </button>
                </li>
              ))}
            </ul>
          </>
        );
      case "where":
        return (
          <>
            <p className="pl-lede-sm">Every place you would like to meet. Choose as many as fit.</p>
            <div
              className="pl-chips pl-chips-lg"
              role="group"
              aria-label="Where you would like to meet"
            >
              {ALL_PLACES.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="pl-chip"
                  aria-pressed={draft.where.includes(p)}
                  onClick={() => set({ where: toggle(draft.where, p) })}
                >
                  {PLACE_LABEL[p]}
                </button>
              ))}
            </div>
            <div className="pl-where-more">
              {draft.where.includes("in_person") ? (
                <div className="pl-inline-fields">
                  <div>
                    <label htmlFor="city">City</label>
                    <input
                      id="city"
                      autoComplete="address-level2"
                      value={draft.city}
                      onChange={(e) => set({ city: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="radius">How far, in km</label>
                    <input
                      id="radius"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={500}
                      value={draft.radius}
                      onChange={(e) => set({ radius: e.target.value })}
                    />
                  </div>
                </div>
              ) : null}
              {draft.where.includes("other_vr") ? (
                <div>
                  <label htmlFor="other_vr">Which VR world?</label>
                  <input
                    id="other_vr"
                    value={draft.other_vr}
                    onChange={(e) => set({ other_vr: e.target.value })}
                  />
                </div>
              ) : null}
              {draft.where.includes("game") ? (
                <div>
                  <label htmlFor="game">Which game and server or world?</label>
                  <input
                    id="game"
                    placeholder="Final Fantasy XIV, Light data centre"
                    value={draft.game}
                    onChange={(e) => set({ game: e.target.value })}
                  />
                </div>
              ) : null}
            </div>
          </>
        );
      case "when":
        return (
          <ul className="pl-options" role="radiogroup" aria-label="When">
            <li>
              <button
                type="button"
                role="radio"
                className="pl-option"
                aria-checked={draft.when === "open"}
                aria-pressed={draft.when === "open"}
                onClick={() => set({ when: "open" })}
              >
                <strong>
                  Open <span className="pl-tag">Recommended</span>
                </strong>
                <small>Your profile stays visible until you hide it.</small>
              </button>
            </li>
            <li>
              <button
                type="button"
                role="radio"
                className="pl-option"
                aria-checked={draft.when === "window"}
                aria-pressed={draft.when === "window"}
                onClick={() => {
                  const patch: Partial<Draft> = { when: "window" };
                  if (!draft.from) {
                    const f = new Date(now.getTime() + 24 * 3600_000);
                    f.setMinutes(0, 0, 0);
                    patch.from = localInput(f);
                    patch.to = localInput(new Date(f.getTime() + 3 * 3600_000));
                  }
                  set(patch);
                }}
              >
                <strong>A time window</strong>
                <small>Only between two dates and times you choose.</small>
              </button>
            </li>
            {draft.when === "window" ? (
              <li className="pl-inline-fields">
                <div>
                  <label htmlFor="from">From</label>
                  <input
                    id="from"
                    type="datetime-local"
                    value={draft.from}
                    onChange={(e) => set({ from: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="to">Until</label>
                  <input
                    id="to"
                    type="datetime-local"
                    value={draft.to}
                    onChange={(e) => set({ to: e.target.value })}
                  />
                </div>
              </li>
            ) : null}
          </ul>
        );
      case "tags":
        return (
          <div className="pl-tag-step">
            <div className="pl-interest-intro">
              <p className="pl-lede-sm">
                Pick a few tags so people can see what you have in common.
              </p>
              {!editMode && !anyTagSelections ? (
                <button type="button" className="pl-linkbtn pl-interest-more" onClick={next}>
                  Skip this step
                </button>
              ) : null}
            </div>
            {tagPartners.length ? (
              <label className="pl-interest-field">
                Choose public tags for
                <select
                  value={selectedPartner?.index ?? -1}
                  onChange={(event) => {
                    // a word typed for one person is added to that person, never to the next one
                    const p = problem("tags");
                    if (p?.field === "own-word") return showProblem("tags", p);
                    setDraft(tagged);
                    setTagWord("");
                    setTagPerson(Number(event.target.value));
                  }}
                >
                  <option value={-1}>You</option>
                  {tagPartners.map(({ person, index }) => (
                    <option value={index} key={person.id ?? index}>
                      {person.name.trim() || `Partner ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <TagPicker
              key={selectedPartner?.index ?? -1}
              privateTagsAvailable={Boolean(me)}
              word={tagWord}
              onWord={setTagWord}
              wordId="own-word"
              value={{
                tags: selectedTagPerson.tags ?? [],
                interests: selectedTagPerson.interests ?? [],
              }}
              onChange={(value) => setDraft(withTags(draft, selectedPartner?.index ?? -1, value))}
            />
            {me && !isPlain(state?.choices?.open_to) ? (
              <IntimateTagsEditor
                key={me.person_id}
                onSaved={() => void reload()}
                onUnsaved={intimateUnsaved}
              />
            ) : null}
          </div>
        );
      case "sharing":
        return waiting ? (
          <SharingLoading />
        ) : (
          <ProfileSharingEditor key={me?.person_id} onUnsaved={sharingUnsaved} />
        );
      case "words":
        return (
          <div className="pl-form">
            <div>
              <label htmlFor="about">About you (optional)</label>
              <textarea
                id="about"
                aria-describedby="about-rule"
                rows={5}
                maxLength={600}
                placeholder="What you like, what an evening with you looks like."
                value={draft.about}
                onChange={(e) => set({ about: e.target.value })}
              />
              <p id="about-rule" className="pl-fine">
                {appName()} is for meeting people. Offering or asking for anything paid is not
                allowed. No links to anything paid. Read the <a href="/terms">terms of use</a>.
              </p>
            </div>
            <div>
              <label htmlFor="base">Home base (optional)</label>
              <input
                id="base"
                maxLength={60}
                value={draft.home_base}
                onChange={(e) => set({ home_base: e.target.value })}
                placeholder="A city, or EU evenings"
              />
            </div>
            <fieldset className="pl-fieldset">
              <legend>Boundaries (optional)</legend>
              <div className="pl-chips">
                {[...suggestions, ...draft.boundaries.filter((b) => !suggestions.includes(b))]
                  .filter((b) => !hiddenBoundaries.includes(b))
                  .map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="pl-chip"
                      aria-pressed={draft.boundaries.includes(s)}
                      onClick={() => toggleBoundary(s)}
                    >
                      {s}
                    </button>
                  ))}
              </div>
              <div className="pl-add-row">
                <label htmlFor="custom" className="pl-sr">
                  Add your own boundary
                </label>
                <input
                  id="custom"
                  value={custom}
                  placeholder="Add your own"
                  aria-describedby="custom-rule custom-notice"
                  onChange={(e) => {
                    setCustom(e.target.value);
                    setCustomNotice("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addBoundary();
                    }
                  }}
                />
                <button type="button" className="pl-btn pl-btn-ghost" onClick={addBoundary}>
                  Add
                </button>
              </div>
              <div>
                <p id="custom-notice" className="pl-interest-notice" role="status">
                  {customNotice}
                </p>
                <p id="custom-rule" className="pl-fine">
                  Up to {BOUNDARY_LIMIT} boundaries, each up to {BOUNDARY_MAX_LENGTH} characters.
                </p>
              </div>
            </fieldset>
          </div>
        );
      case "account":
        return (
          <div className="pl-wizard-account">
            <p className="pl-lede-sm">Last step: your login. Then your profile goes on.</p>
            <div className="pl-tabs-row" role="tablist" aria-label="Make an account or sign in">
              <button
                type="button"
                role="tab"
                aria-selected={!haveAccount}
                onClick={() => setHaveAccount(false)}
              >
                I am new here
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={haveAccount}
                onClick={() => setHaveAccount(true)}
              >
                I have an account
              </button>
            </div>
            <div role="tabpanel">
              {haveAccount ? (
                <SignInForm
                  onDone={async () => {
                    await reload();
                  }}
                />
              ) : (
                <SignUpForm
                  submitLabel="Create my account and profile"
                  defaultName={draft.me.name}
                  after="and your profile is one click away: it waits here for you"
                />
              )}
            </div>
          </div>
        );
    }
  };

  const previewCard = (
    <aside className="pl-preview" aria-label="Preview">
      <h2>How it will look in Browse</h2>
      <ListingCard listing={preview} household={previewHousehold} now={now} preview />
    </aside>
  );

  // ---- the editor: every question on one page, filled in, saved in one go ----
  if (editMode && editing) {
    const held = me?.held;
    const visible = isLive(editing, now) && !held && !me?.reading && profileLinked === true;
    return (
      <>
        <header className="pl-pagehead pl-editor-head">
          <h1>My profile</h1>
          <p>
            Everything your profile says, filled in as it is now. Change what you like, then save.
          </p>
          {!held?.closed ? (
            <div className={`pl-editor-state ${visible ? "is-on" : "is-off"}`}>
              <span className={`pl-state ${visible ? "pl-state-on" : ""}`}>
                {visible
                  ? "Visible in Browse"
                  : held
                    ? "Hidden while we look at it"
                    : editing.status === "off"
                      ? "Hidden from Browse"
                      : me?.reading || profileLinked === false
                        ? "Not in Browse yet"
                        : profileLinked === null
                          ? "Checking Browse"
                          : profileLinked === "failed"
                            ? "Browse could not be checked. Trying again."
                            : "Not in Browse: its time window is over"}
              </span>
              {editing.status === "on" ? (
                <button
                  type="button"
                  className="pl-btn pl-btn-ghost pl-btn-sm"
                  disabled={showing}
                  onClick={() =>
                    void show(
                      "removeListing",
                      editing.id,
                      "Your profile is hidden. Nobody new finds it in Browse.",
                    )
                  }
                >
                  Hide from Browse
                </button>
              ) : (
                <button
                  type="button"
                  className="pl-btn pl-btn-ghost pl-btn-sm"
                  disabled={showing}
                  onClick={() =>
                    void show("turnBackOn", editing.id, "Your profile is visible in Browse again.")
                  }
                >
                  Show in Browse again
                </button>
              )}
            </div>
          ) : null}
        </header>

        <div className="pl-wizard-grid has-preview">
          <form
            className="pl-editor-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {EDIT_SECTIONS.map((s) => (
              <section
                key={s}
                id={`sec-${s}`}
                className="pl-edit-section"
                aria-labelledby={`h-${s}`}
              >
                <h2 id={`h-${s}`}>{SECTION_TITLE[s]}</h2>
                {body(s)}
                {errorAt === s ? (
                  <p className="pl-error" role="alert">
                    {error}
                  </p>
                ) : null}
              </section>
            ))}
            <div className="pl-wizard-nav pl-editor-nav">
              <p className="pl-error" role="alert">
                {error && errorAt === null
                  ? error
                  : error
                    ? `${SECTION_TITLE[errorAt as StepId]}: ${error}`
                    : ""}
              </p>
              <button type="submit" className="pl-btn pl-btn-primary pl-btn-lg" disabled={busy}>
                {busy ? "Saving" : "Save my profile"}
              </button>
            </div>
          </form>
          {previewCard}
        </div>
      </>
    );
  }

  // ---- the wizard: one question per screen ----
  const showPreview = step === "words" || step === "picture";
  return (
    <main id="main" className="pl-page pl-wizard">
      <header className="pl-wizard-head">
        <p className="pl-kicker">
          <span>Create your profile</span>
          <span className="pl-wizard-count">
            Step {index + 1} of {steps.length}
          </span>
        </p>

        {/* the kicker says "Step 3 of 7" in words; the dots only show it */}
        <ol className="pl-dots" aria-hidden="true">
          {steps.map((s, i) => (
            <li key={s} className={i < index ? "is-done" : i === index ? "is-here" : ""} />
          ))}
        </ol>
      </header>

      <div className={`pl-wizard-grid ${showPreview ? "has-preview" : ""}`}>
        <section className="pl-wizard-step" aria-labelledby="wiz-h">
          <h1 id="wiz-h" ref={heading} tabIndex={-1}>
            {STEP_TITLE[step]}
          </h1>

          {body(step)}
          {step === "words" ? (
            <p className="pl-meta">
              {created
                ? wordsLeft
                  ? "Your profile is made. What you wrote about yourself, its pictures and its videos are left to save."
                  : "Your profile is made. Only its pictures and videos are left to save. Its answers can be changed in My profile."
                : `New profiles appear on ${appName()} only. You can choose other apps in My profile.`}
            </p>
          ) : null}

          <p className="pl-error" role="alert">
            {error}
          </p>

          {step !== "account" ? (
            <div className="pl-wizard-nav">
              {index > 0 && !created ? (
                <button type="button" className="pl-btn pl-btn-ghost" onClick={() => go(index - 1)}>
                  Back
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className={`pl-btn ${step === "words" ? "pl-btn-primary" : "pl-btn-ink"} pl-btn-lg`}
                disabled={busy}
                onClick={next}
              >
                {busy
                  ? "One moment"
                  : step === "words"
                    ? created
                      ? wordsLeft
                        ? "Save again"
                        : "Save the gallery again"
                      : "Create your profile"
                    : step === "picture" && !pic.url
                      ? "Skip for now"
                      : "Next"}
              </button>
            </div>
          ) : (
            <div className="pl-wizard-nav">
              <button type="button" className="pl-btn pl-btn-ghost" onClick={() => go(index - 1)}>
                Back
              </button>
              <span />
            </div>
          )}
        </section>

        {showPreview ? previewCard : null}
      </div>
      <SignedInFinisher step={step} submit={submit} />
    </main>
  );
}

// Once the sign-in on the last step worked, create the profile without another click.
function SignedInFinisher({ step, submit }: { step: StepId; submit: () => Promise<void> }) {
  const { me } = useDemo();
  const fired = useRef(false);
  const wasAccount = useRef(false);
  useEffect(() => {
    if (step === "account") wasAccount.current = true;
  }, [step]);
  useEffect(() => {
    if (me && wasAccount.current && !fired.current) {
      fired.current = true;
      void submit();
    }
  }, [me, submit]);
  return null;
}

// The picture: optional while creating, changed or removed in the editor. Any image the browser
// can read, made square and small before it leaves the device; saved with the profile.
export function PictureStep({
  pic,
  setPic,
  initials,
  optional,
  extraImages,
  setExtraImages,
  videos,
  setVideos,
  savedImages,
  setSavedImages,
  savedVideos,
  setSavedVideos,
  galleryReady,
  galleryError,
  onGalleryRetry,
  onBusy,
}: {
  pic: PictureDraft;
  setPic: (p: PictureDraft) => void;
  initials: string;
  optional: boolean;
  extraImages: File[];
  setExtraImages: (files: File[]) => void;
  videos: File[];
  setVideos: (files: File[]) => void;
  savedImages: GalleryImage[];
  setSavedImages: (images: GalleryImage[]) => void;
  savedVideos: GalleryVideo[];
  setSavedVideos: (videos: GalleryVideo[]) => void;
  galleryReady: boolean;
  galleryError: string;
  /** reads the gallery again after it could not be loaded */
  onGalleryRetry: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => onBusy(busy), [busy, onBusy]);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [videoPreviews, setVideoPreviews] = useState<string[]>([]);
  const extraSavedStart = pic.promote ? 0 : pic.remove ? 2 : 1;
  const remainingPictures =
    savedImages.length -
    (pic.remove && savedImages.length ? 1 : 0) +
    (pic.blob && !savedImages.length ? 1 : 0) +
    extraImages.length;
  const stagedLead = leadsFromNew({ pic, saved: savedImages, extras: extraImages });
  const mainPictureUrl = pic.promote
    ? imagePreviews[0] || pic.url
    : pic.url ||
      (pic.remove ? savedImages[1]?.url : savedImages[0]?.url) ||
      (stagedLead ? imagePreviews[0] : "");

  // Make a picture from the gallery the main one; the former main picture goes into the gallery.
  const makeMain = async (target: MainTarget) => {
    const next = makeMainPicture({ pic, saved: savedImages, extras: extraImages }, target);
    if (next.saved === savedImages && next.extras === extraImages) return;
    const lead = next.extras[0];
    // A new picture has no address yet: the live preview needs one.
    const url =
      target.from === "new" && lead ? await blobToDataUrl(lead).catch(() => "") : next.pic.url;
    setSavedImages(next.saved);
    setExtraImages(next.extras);
    setPic({ ...next.pic, url });
    setNotice("That picture is now your main picture. The one before it is in your gallery.");
  };

  useEffect(() => {
    const urls = extraImages.map((file) => URL.createObjectURL(file));
    setImagePreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [extraImages]);
  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    void Promise.all(
      videos.map(async (file) => {
        try {
          const url = URL.createObjectURL(await videoPoster(file));
          urls.push(url);
          return url;
        } catch {
          return "";
        }
      }),
    ).then((next) => {
      if (alive) setVideoPreviews(next);
    });
    return () => {
      alive = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [videos]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setBusy(true);
    const r = await squareOrFail(file);
    if (input.current) input.current.value = "";
    if (!r.ok) {
      setBusy(false);
      return setError(r.error);
    }
    const url = await blobToDataUrl(r.blob).catch(() => "");
    setBusy(false);
    if (!url) return setError("That picture could not be shown. Try another one.");
    setNotice("");
    if (pic.promote && stagedLead) {
      // The main picture is the first new one: the chosen picture takes its place, and the
      // saved pictures stay where they are.
      const file = new File([r.blob], "main.webp", { type: r.blob.type || "image/webp" });
      setKindOfNewPicture(file, pic.kind);
      setExtraImages([file, ...extraImages.slice(1)]);
      return setPic({ ...pic, url });
    }
    setPic({ ...pic, blob: r.blob, url, remove: false });
  };

  const addPictures = async (files: FileList | null) => {
    if (!files?.length) return;
    const next = [...extraImages, ...Array.from(files)];
    if (
      next.length +
        savedImages.length -
        (pic.remove && savedImages.length ? 1 : 0) +
        (pic.blob && !savedImages.length ? 1 : 0) >
      MAX_GALLERY_IMAGES
    )
      return setError("Choose at most 12 pictures.");
    if (next.some((file) => !["image/jpeg", "image/png", "image/webp"].includes(file.type)))
      return setError("Use JPEG, PNG or WebP pictures.");
    setError("");
    setBusy(true);
    try {
      const prepared = await Promise.all(
        Array.from(files).map(async (file) => {
          const result = await squareOrFail(file);
          if (!result.ok) throw new Error(result.error);
          return new File([result.blob], file.name.replace(/\.[^.]+$/, "") + ".webp", {
            type: "image/webp",
          });
        }),
      );
      setExtraImages([...extraImages, ...prepared]);
    } catch (cause) {
      setError(memberMessage(cause, "One picture could not be read. Try another one."));
    } finally {
      setBusy(false);
    }
  };

  const addVideo = async (file: File | undefined) => {
    if (!file) return;
    if (videos.length + savedVideos.length >= MAX_GALLERY_VIDEOS)
      return setError("Choose at most three videos.");
    if (!remainingPictures) return setError("Add a picture before adding a video.");
    setBusy(true);
    try {
      await videoDurationMs(file);
      await videoPoster(file);
      setVideos([...videos, file]);
      setError("");
    } catch (cause) {
      setError(memberMessage(cause, "That video could not be read. Try another one."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pl-picture">
      {optional ? (
        <p className="pl-lede-sm">Add pictures or a short video, or skip this for now.</p>
      ) : null}
      {galleryError ? (
        <p className="pl-error" role="alert">
          {galleryError}{" "}
          <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" onClick={onGalleryRetry}>
            Try again
          </button>
        </p>
      ) : null}
      {!galleryReady ? <p className="pl-fine">Loading your gallery…</p> : null}
      <h3>Main profile picture</h3>
      <div className="pl-picture-row">
        <div className="pl-picture-frame">
          {mainPictureUrl ? (
            <img src={mainPictureUrl} width={160} height={160} alt="Your main profile picture" />
          ) : (
            <span aria-hidden="true">{initials || "?"}</span>
          )}
        </div>
        <div className="pl-picture-actions">
          <label className={`pl-btn pl-btn-ink pl-file ${busy ? "is-busy" : ""}`}>
            {busy ? "One moment" : mainPictureUrl ? "Choose another picture" : "Choose a picture"}
            <input
              ref={input}
              type="file"
              accept="image/*"
              disabled={busy}
              onChange={(e) => void choose(e.target.files?.[0])}
            />
          </label>
          {pic.blob ||
          (!pic.remove && savedImages.length > 0) ||
          (pic.remove && savedImages.length > 1) ||
          stagedLead ? (
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              disabled={busy}
              onClick={() => {
                if (pic.promote && stagedLead) {
                  // the promoted new picture goes; the saved picture behind it leads again
                  setExtraImages(extraImages.slice(1));
                  setPic({
                    ...pic,
                    url: savedImages[0]?.url ?? "",
                    promote: false,
                    kind: fromRecordKind(savedImages[0]?.record["kind"]),
                  });
                } else if (pic.blob) {
                  setPic({ ...pic, blob: null, url: "", remove: savedImages.length > 0 });
                } else if (pic.remove && savedImages.length > 1) {
                  const next = savedImages.filter((_, index) => index !== 1);
                  setSavedImages(next);
                  const kind = next[1]?.record["kind"];
                  if (kind === "photo" || kind === "avatar" || kind === "game-character")
                    setPic({ ...pic, kind: kind === "game-character" ? "game_character" : kind });
                } else if (!pic.remove && savedImages.length) {
                  const kind = savedImages[1]?.record["kind"];
                  setPic({
                    ...pic,
                    blob: null,
                    url: "",
                    remove: true,
                    kind:
                      kind === "photo" || kind === "avatar"
                        ? kind
                        : kind === "game-character"
                          ? "game_character"
                          : pic.kind,
                  });
                } else if (stagedLead) {
                  setExtraImages(extraImages.slice(1));
                }
              }}
            >
              Remove main picture
            </button>
          ) : null}
        </div>
      </div>
      <fieldset className="pl-fieldset">
        <legend>Main picture is</legend>
        <div className="pl-chips">
          {PICTURE_KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              className="pl-chip"
              aria-pressed={pic.kind === k.id}
              onClick={() => setPic({ ...pic, kind: k.id })}
            >
              {k.label}
            </button>
          ))}
        </div>
      </fieldset>
      <p className="pl-fine" role="status">
        {notice}
      </p>
      <div className="pl-gallery-more">
        <h3>More photos and short videos</h3>
        <div className="pl-gallery-grid">
          {savedImages.slice(extraSavedStart).map((item, index) => (
            <div className="pl-gallery-card" key={`saved-image-${index}`}>
              {item.url ? (
                <img
                  src={item.url}
                  alt={`Saved profile picture ${index + extraSavedStart + 1}`}
                  width={160}
                  height={160}
                />
              ) : (
                <span className="pl-gallery-placeholder">Picture unavailable</span>
              )}
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                disabled={busy || !item.url}
                onClick={() => void makeMain({ from: "saved", item })}
                aria-label={`Make saved picture ${index + extraSavedStart + 1} the main picture`}
              >
                Make main picture
              </button>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() =>
                  setSavedImages(savedImages.filter((_, i) => i !== index + extraSavedStart))
                }
                aria-label={`Remove saved picture ${index + extraSavedStart + 1}`}
              >
                Remove picture
              </button>
            </div>
          ))}
          {extraImages.slice(stagedLead ? 1 : 0).map((file, index) => (
            <div className="pl-gallery-card" key={`new-image-${index}-${file.name}`}>
              {imagePreviews[index + (stagedLead ? 1 : 0)] ? (
                <img
                  src={imagePreviews[index + (stagedLead ? 1 : 0)]}
                  alt={`New picture ${index + 1}`}
                  width={160}
                  height={160}
                />
              ) : null}
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                disabled={busy}
                onClick={() => void makeMain({ from: "new", file })}
                aria-label={`Make new picture ${index + 1} the main picture`}
              >
                Make main picture
              </button>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() =>
                  setExtraImages(extraImages.filter((_, i) => i !== index + (stagedLead ? 1 : 0)))
                }
                aria-label={`Remove new picture ${index + 1}`}
              >
                Remove picture
              </button>
            </div>
          ))}
          {savedVideos.map((item, index) => (
            <div className="pl-gallery-card" key={`saved-video-${index}`}>
              {item.poster ? (
                <img
                  src={item.poster}
                  alt={`Saved video ${index + 1} cover`}
                  width={160}
                  height={160}
                />
              ) : (
                <span className="pl-gallery-placeholder">Video cover unavailable</span>
              )}
              <span className="pl-gallery-type">Video {index + 1}</span>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() => setSavedVideos(savedVideos.filter((_, i) => i !== index))}
                aria-label={`Remove saved video ${index + 1}`}
              >
                Remove video
              </button>
            </div>
          ))}
          {videos.map((file, index) => (
            <div className="pl-gallery-card" key={`new-video-${index}-${file.name}`}>
              {videoPreviews[index] ? (
                <img
                  src={videoPreviews[index]}
                  alt={`New video ${index + 1} cover`}
                  width={160}
                  height={160}
                />
              ) : (
                <span className="pl-gallery-placeholder">Video</span>
              )}
              <span className="pl-gallery-type">{file.name}</span>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() => setVideos(videos.filter((_, i) => i !== index))}
                aria-label={`Remove new video ${index + 1}`}
              >
                Remove video
              </button>
            </div>
          ))}
        </div>
      </div>
      <div className="pl-gallery-add">
        <label className="pl-btn pl-btn-ghost pl-file">
          Add photos
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={
              busy ||
              !galleryReady ||
              extraImages.length +
                savedImages.length -
                (pic.remove && savedImages.length ? 1 : 0) >=
                MAX_GALLERY_IMAGES
            }
            onChange={(event) => {
              void addPictures(event.target.files);
              event.target.value = "";
            }}
          />
        </label>
        <label className="pl-btn pl-btn-ghost pl-file">
          Add a short video
          <input
            type="file"
            accept="video/mp4,video/webm"
            disabled={
              busy ||
              !galleryReady ||
              videos.length + savedVideos.length >= MAX_GALLERY_VIDEOS ||
              !remainingPictures
            }
            onChange={(event) => {
              void addVideo(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      {!remainingPictures ? <p className="pl-fine">Add a picture before adding a video.</p> : null}
      <p className="pl-fine">
        A photo, your avatar or your game character: all count the same here. It is made square and
        small before it leaves your device.
      </p>
      {error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function WhoStep({
  draft,
  set,
  signedInName,
  Heading,
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  signedInName: string | null;
  /** h2 under the wizard's question, h3 under a section of the editor */
  Heading: "h2" | "h3";
}) {
  const choose = (kind: HouseholdKind) => {
    const want = kind === "single" ? 0 : kind === "couple" ? 1 : Math.max(2, draft.partners.length);
    // partners with a login of their own stay: only they can leave
    const joined = draft.partners.filter((p) => p.joined);
    const others = draft.partners.filter((p) => !p.joined);
    const partners = [...joined, ...others].slice(0, Math.max(want, joined.length));
    while (partners.length < want) partners.push({ name: "", genders: noGenders() });
    set({ kind, partners });
  };
  const setPartner = (i: number, patch: Partial<PersonDraft>) =>
    set({ partners: draft.partners.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  return (
    <>
      <div className="pl-tiles" role="group" aria-label="Who is coming">
        {KIND_TILES.map((t) => (
          <button
            key={t.kind}
            type="button"
            className="pl-tile"
            aria-pressed={draft.kind === t.kind}
            onClick={() => choose(t.kind)}
          >
            <img src={t.img} alt="" width={800} height={800} loading="eager" decoding="async" />
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {draft.kind ? (
        <div className="pl-who-people">
          <div className="pl-who-person">
            {draft.kind !== "single" ? (
              <Heading>{signedInName ? `You, ${signedInName}` : "You"}</Heading>
            ) : null}
            {!signedInName ? (
              <div>
                <label htmlFor="me-name">Your first name</label>
                <input
                  id="me-name"
                  autoComplete="given-name"
                  value={draft.me.name}
                  onChange={(e) => set({ me: { ...draft.me, name: e.target.value } })}
                />
              </div>
            ) : null}
            <GenderPicker
              legend="I am"
              id="word-me"
              value={draft.me.genders}
              onChange={(genders) => set({ me: { ...draft.me, genders } })}
            />
          </div>
          {draft.kind === "single"
            ? null
            : draft.partners.map((p, i) =>
                p.joined ? (
                  <div className="pl-who-person" key={p.id ?? i}>
                    <Heading>{p.name}</Heading>
                    <p className="pl-fine">
                      {p.name} has a login of their own and changes their own details. Only {p.name}{" "}
                      can leave the profile, by deleting their account.
                    </p>
                  </div>
                ) : (
                  <div className="pl-who-person" key={p.id ?? `new-${i}`}>
                    <Heading>
                      {draft.kind === "couple" ? "Your partner" : `Person ${i + 2}`}
                    </Heading>
                    <div>
                      <label htmlFor={`partner-${i}`}>First name</label>
                      <input
                        id={`partner-${i}`}
                        value={p.name}
                        onChange={(e) => setPartner(i, { name: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor={`partner-age-${i}`}>Age (optional)</label>
                      <input
                        id={`partner-age-${i}`}
                        inputMode="numeric"
                        maxLength={3}
                        value={p.age ?? ""}
                        onChange={(e) => setPartner(i, { age: e.target.value.replace(/\D/g, "") })}
                      />
                    </div>
                    <GenderPicker
                      legend={`${p.name.trim() || (draft.kind === "couple" ? "Your partner" : `Person ${i + 2}`)} is`}
                      id={`word-partner-${i}`}
                      value={p.genders}
                      onChange={(genders) => setPartner(i, { genders })}
                    />
                    {draft.kind === "group" && draft.partners.length > 2 ? (
                      <button
                        type="button"
                        className="pl-linkbtn"
                        onClick={() => set({ partners: draft.partners.filter((_, j) => j !== i) })}
                      >
                        Remove this person
                      </button>
                    ) : null}
                  </div>
                ),
              )}
          {draft.kind === "group" && draft.partners.length < 5 ? (
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              onClick={() =>
                set({ partners: [...draft.partners, { name: "", genders: noGenders() }] })
              }
            >
              Add someone
            </button>
          ) : null}
          {draft.kind !== "single" ? (
            <p className="pl-fine">
              You fill them in and speak for your profile; they need no login. If they would like
              one of their own later, you find a personal link for each of them in your account.
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
