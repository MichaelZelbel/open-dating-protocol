// The actions a person can take in the app, as plain data. The browser applies one at once on its
// own copy (so the screen answers instantly) and sends the same action to the server, which applies
// it to the real street through the same ops.ts functions the assistant door uses. The app always
// acts as the signed-in person; the assistant has its own door, /mcp.
import { z } from "zod";
import {
  answerKnock,
  editLight,
  sendKnock,
  setMandate,
  turnBackOn,
  turnOffLight,
  turnOnLight,
  updatePartner,
  updateProfile,
  verifyPerson,
  withdrawKnock,
  type Ctx,
  type HouseholdInput,
  type LightInput,
} from "./ops";
import type { Mandate } from "./types";

const place = z.enum([
  "in_person",
  "vrchat",
  "resonite",
  "chilloutvr",
  "second_life",
  "other_vr",
  "game",
  "call",
]);
// Exact words: a listed word (Gender or Also group), "Another word", "couples" or "groups". The old group names
// (women, men, nonbinary) are accepted as aliases and read as one word each.
const meet = z.string().min(1).max(40);
const mix = z.enum(["woman_man", "two_women", "two_men"]);
const openTo = z.enum([
  "friendship",
  "talk_flirt",
  "dating",
  "casual",
  "serious",
  "meet_couple",
  "group_fun",
  "social",
  "flirting",
  "soft_swap",
  "full_swap",
  "same_room",
  "invite_single",
  "massage_tantra",
]);
// What a person is: the words they chose (`genders`). The old `gender` and `gender_word` still work.
const genders = z.array(z.string().min(1).max(40)).min(1).max(6);
const oldGender = z.enum(["woman", "man", "nonbinary", "other"]);
const genderFields = {
  genders: genders.optional(),
  gender: oldGender.optional(),
  gender_word: z.string().max(40).optional(),
};
const id = z.string().min(1).max(80);
const publicTagFields = {
  tags: z.array(z.string()).optional(),
  interests: z.array(z.string()).optional(),
};

const when = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open") }),
  z.object({ kind: z.literal("window"), from: z.string().max(40), to: z.string().max(40) }),
  z.object({ kind: z.literal("now"), until: z.string().max(40) }),
]);

export const lightInputSchema = z.object({
  meet: z.array(meet).max(24),
  couple_mix: z.array(mix).max(3).optional(),
  open_to: z.array(openTo).max(13),
  where: z.array(place).max(8),
  city: z.string().max(80).optional(),
  radius_km: z.number().finite().optional(),
  other_vr: z.string().max(80).optional(),
  game: z.string().max(100).optional(),
  headline: z.string().max(200),
  note: z.string().max(1000).optional(),
  boundaries: z.array(z.string().max(80)).max(12).optional(),
  when: when.optional(),
});

// Who is in the account. In the profile editor a partner already there carries their id (one
// without is new, one left out is removed), and "about" and home base travel with it.
export const householdInputSchema = z.object({
  kind: z.enum(["single", "couple", "group"]),
  me: z.object({ ...genderFields, ...publicTagFields }),
  partners: z
    .array(
      z.object({
        id: id.optional(),
        name: z.string().max(40),
        ...genderFields,
        ...publicTagFields,
        age: z.number().int().optional(),
      }),
    )
    .max(5),
  about: z.string().max(2000).optional(),
  home_base: z.string().max(200).optional(),
});

export const actionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("sendKnock"),
    light_id: id,
    reason: z.string().max(2000),
    kind: z.enum(["date", "friends"]).optional(),
  }),
  z.object({
    type: z.literal("answerKnock"),
    knock_id: id,
    answer: z.enum(["yes", "no", "yes_as_friends"]),
  }),
  z.object({ type: z.literal("withdrawKnock"), knock_id: id }),
  z.object({ type: z.literal("turnOnLight"), light: lightInputSchema }),
  z.object({ type: z.literal("editLight"), light_id: id, light: lightInputSchema }),
  z.object({ type: z.literal("turnOffLight"), light_id: id }),
  z.object({ type: z.literal("turnBackOn"), light_id: id }),
  z.object({
    type: z.literal("setMandate"),
    may: z
      .object({
        browse: z.boolean().optional(),
        post_lights: z.boolean().optional(),
        send_knocks: z.boolean().optional(),
        answer_knocks: z.boolean().optional(),
        chat: z.boolean().optional(),
      })
      .optional(),
    knocks_per_day: z.number().finite().optional(),
  }),
  z.object({ type: z.literal("verifyPerson") }),
  z.object({
    type: z.literal("updateProfile"),
    ...genderFields,
    about: z.string().max(2000).optional(),
    home_base: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal("updatePartner"),
    person_id: id,
    name: z.string().max(80).optional(),
    age: z.number().int().nullable().optional(),
    ...genderFields,
  }),
]);

export type Action = z.infer<typeof actionSchema>;
export type HouseholdInputData = z.infer<typeof householdInputSchema>;
export type LightInputData = z.infer<typeof lightInputSchema>;

// Setting up a profile is not an app action: it also writes invites, so the server does it in
// one go with the first light (finishWizard).
export function toHouseholdInput(h: HouseholdInputData): HouseholdInput {
  return {
    kind: h.kind,
    me: stripUndefined(h.me),
    partners: h.partners.map((p) => stripUndefined(p)),
  };
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export function toLightInput(l: z.infer<typeof lightInputSchema>): LightInput {
  return stripUndefined(l) as LightInput;
}

// The app door: every action is a person's own.
export function applyAction(ctx: Ctx, a: Action): unknown {
  switch (a.type) {
    case "sendKnock":
      return sendKnock(ctx, "person", {
        light_id: a.light_id,
        reason: a.reason,
        ...(a.kind ? { kind: a.kind } : {}),
      });
    case "answerKnock":
      return answerKnock(ctx, "person", { knock_id: a.knock_id, answer: a.answer });
    case "withdrawKnock":
      return withdrawKnock(ctx, "person", a.knock_id);
    case "turnOnLight":
      return turnOnLight(ctx, "person", toLightInput(a.light));
    case "editLight":
      return editLight(ctx, "person", a.light_id, toLightInput(a.light));
    case "turnOffLight":
      return turnOffLight(ctx, "person", a.light_id);
    case "turnBackOn":
      return turnBackOn(ctx, "person", a.light_id);
    case "setMandate":
      return setMandate(ctx, "person", {
        ...(a.may ? { may: stripUndefined(a.may) as Partial<Mandate["may"]> } : {}),
        ...(a.knocks_per_day !== undefined ? { knocks_per_day: a.knocks_per_day } : {}),
      });
    case "verifyPerson":
      return verifyPerson(ctx, "person");
    case "updateProfile":
      return updateProfile(ctx, "person", {
        genders: a.genders,
        gender: a.gender,
        gender_word: a.gender_word,
        about: a.about,
        home_base: a.home_base,
      });
    case "updatePartner":
      return updatePartner(ctx, "person", {
        person_id: a.person_id,
        name: a.name,
        age: a.age,
        genders: a.genders,
        gender: a.gender,
        gender_word: a.gender_word,
      });
  }
}
