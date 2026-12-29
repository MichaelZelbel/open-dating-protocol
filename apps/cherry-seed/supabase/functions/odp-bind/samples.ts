// The ten fictional sample profiles (SPEC.md §13). A sample is an operator-held AT account read
// through the same projector as a member's, so the only thing that makes one a sample is the
// server-side allowlist (public.odp_sample_sources), never the shape of its DID. A DID that looks
// like demo-07 but is on no allowlist row is an ordinary linked account and nothing more.
import { BRAND, type Brand } from "../_shared/brand-defaults.ts";
import { settingOrBrand } from "../_shared/settings.ts";
import { isOwnListing } from "../_shared/app-origin.ts";
import { ownOrigin } from "../_shared/origins.ts";

/** The client URI the operator writes into the sample listings (`ODP_SAMPLE_CREATOR`). */
export const sampleCreator = (brand: Brand = BRAND): string =>
  settingOrBrand("ODP_SAMPLE_CREATOR", brand.sampleCreator);

export const SAMPLE_COUNT = 10;

export function sampleDid(ordinal: number, brand: Brand = BRAND): string {
  if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > SAMPLE_COUNT)
    throw new Error("A fictional sample has an ordinal from 1 to 10");
  const template = settingOrBrand("ODP_SAMPLE_DID_TEMPLATE", brand.sampleDidTemplate);
  if (!template.includes("NN")) throw new Error("ODP_SAMPLE_DID_TEMPLATE must contain NN for the sample number");
  return template.replace("NN", String(ordinal).padStart(2, "0"));
}

export type SampleSource = { sample: boolean; purge: boolean };

/**
 * What the projector should do with one linked profile.
 *
 * `registered` is the DID the allowlist holds for this household, or null when the household is
 * not a sample at all. A registered household whose link points somewhere else is purged rather
 * than projected: the allowlist, not the link, decides which record a sample reads from.
 */
export function sampleSource(registered: string | null | undefined, linkDid: string): SampleSource {
  if (!registered) return { sample: false, purge: false };
  if (registered !== linkDid) return { sample: false, purge: true };
  return { sample: true, purge: false };
}

/** Whether the listing this app's database links to was signed by the app that has to have made it. */
export function rightCreator(sample: boolean, createdBy: unknown): boolean {
  return sample ? createdBy === sampleCreator() : isOwnListing(createdBy, ownOrigin(), true);
}
