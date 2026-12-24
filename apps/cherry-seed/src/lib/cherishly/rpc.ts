// How the app's actions and the assistant's tools reach the database: one Postgres function per
// protocol action (db/migrations/0003_actions.sql), the same functions for both doors. The
// assistant door passes its key as p_key; the app passes nothing and acts as the session's person.
import type { Action } from "@/protocol/actions";
import { ProtocolError } from "@/protocol/rules";

export type RpcCall = { fn: string; args: Record<string, unknown> };

/** A refusal from the database: the plain-words message, the protocol's code in the hint. */
export type DbError = { message: string; hint?: string | null; code?: string | null };

// The calls a Supabase client makes. Kept this small so tests can stand in for the database.
export type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: DbError | null }>;

const defined = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function actionToRpc(a: Action): RpcCall {
  switch (a.type) {
    case "sendLike":
      return {
        fn: "send_like",
        args: { p_listing_id: a.listing_id, p_reason: a.reason, ...(a.kind ? { p_kind: a.kind } : {}) },
      };
    case "answerLike":
      return { fn: "answer_like", args: { p_like_id: a.like_id, p_answer: a.answer } };
    case "withdrawLike":
      return { fn: "withdraw_like", args: { p_like_id: a.like_id } };
    case "createListing":
      return { fn: "create_listing", args: { p_listing: defined(a.listing) } };
    case "editListing":
      return { fn: "edit_listing", args: { p_listing_id: a.listing_id, p_listing: defined(a.listing) } };
    case "removeListing":
      return { fn: "remove_listing", args: { p_listing_id: a.listing_id } };
    case "turnBackOn":
      return { fn: "turn_back_on", args: { p_listing_id: a.listing_id } };
    case "setMandate":
      return {
        fn: "set_mandate",
        args: defined({
          p_may: a.may ? defined(a.may) : undefined,
          p_likes_per_day: a.likes_per_day,
        }),
      };
    case "verifyPerson":
      return { fn: "verify_person", args: {} };
    case "updateProfile":
      return {
        fn: "update_profile",
        args: defined({
          p_genders: a.genders,
          p_gender: a.gender,
          p_gender_word: a.gender_word,
          p_about: a.about,
          p_home_base: a.home_base,
        }),
      };
    case "updatePartner":
      return {
        fn: "update_partner",
        args: defined({
          p_person_id: a.person_id,
          p_name: a.name,
          p_age: a.age,
          p_genders: a.genders,
          p_gender: a.gender,
          p_gender_word: a.gender_word,
        }),
      };
  }
}

/** The protocol's refusal for a database error: its code is in the hint. */
export function protocolErrorOf(e: DbError): ProtocolError {
  if (e.hint) return new ProtocolError(e.hint, e.message);
  // the function is not in the database (yet): PostgREST's schema-cache miss, or Postgres's own
  if (e.code === "PGRST202" || e.code === "42883")
    return new ProtocolError("function_missing", "The database has no such function.");
  // permission denied for a function: only a signed-in person may call it
  if (e.code === "42501")
    return new ProtocolError("not_signed_in", "Sign in first. Your session may have ended.");
  return new ProtocolError("error", "Something went wrong. Try again.");
}

/** Calls a function and returns its data, or throws the protocol's refusal. */
export async function call<T>(rpc: Rpc, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc(fn, args);
  if (error) throw protocolErrorOf(error);
  return data as T;
}
