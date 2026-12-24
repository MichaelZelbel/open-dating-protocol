import { matchesListingTarget } from "../space-address";
import { Lexicons, jsonToLex, type LexiconDoc } from "@atproto/lexicon";
import defs from "./lexicons/defs.json";
import profile from "./lexicons/profile.json";
import listing from "./lexicons/listing.json";

// Snapshots of the published Open Dating Protocol Lexicons. Alpha PDS hosts need not
// compile third-party schemas, so validate before writes and after reads instead.
const lexicons = new Lexicons([defs, profile, listing] as LexiconDoc[]);

export function validateDatingRecord(collection: string, value: unknown): void {
  if (
    collection !== "com.opendatingprotocol.profile" &&
    collection !== "com.opendatingprotocol.listing"
  )
    throw new Error("Unsupported Open Dating Protocol record");
  if (
    !value ||
    typeof value !== "object" ||
    (value as Record<string, unknown>)["$type"] !== collection
  )
    throw new Error("Open Dating record has the wrong type");
  lexicons.assertValidRecord(collection, jsonToLex(value as Parameters<typeof jsonToLex>[0]));
}

export function validateListingTarget(value: unknown, expectedProfileUri: string): void {
  if (
    !value ||
    typeof value !== "object" ||
    !matchesListingTarget((value as Record<string, unknown>)["profile"], expectedProfileUri)
  )
    throw new Error("Open Dating listing points to another profile");
}
