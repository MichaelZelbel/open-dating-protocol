// What Browse shows, split in two so the two can never be confused for each other: the real
// people a viewer is allowed to meet, matched both ways as always, and the fictional samples the
// server's allowlist names, which every visitor may read and which receive nothing (SPEC.md §13).
import { lightIsLive, streetLights } from "@/protocol/ops";
import type { Household, Light, Place, State } from "@/protocol/types";

export type BrowseItem = { light: Light; household: Household; why?: string };
export type BrowseFilter = { kinds?: Household["kind"][]; where?: Place[] };

export function splitBrowse(
  state: State,
  now: Date,
  personId: string | null,
  filter: BrowseFilter = {},
): { real: BrowseItem[]; samples: BrowseItem[] } {
  const kinds = filter.kinds ?? [];
  const places = filter.where ?? [];
  const real = personId
    ? streetLights(state, now, personId, { kinds, where: places }).filter(
        (item) => !item.household.sample,
      )
    : [];
  const samples = state.lights
    .flatMap<BrowseItem>((light) => {
      const household = state.households.find((h) => h.id === light.household_id);
      if (
        !household?.sample ||
        !lightIsLive(state, light, now) ||
        (kinds.length > 0 && !kinds.includes(household.kind)) ||
        (places.length > 0 && !light.where.some((place) => places.includes(place)))
      )
        return [];
      return [{ light, household }];
    })
    // The operator's order: hh_odp_sample_01 to hh_odp_sample_10, so the board never reshuffles.
    .sort((a, b) => a.household.id.localeCompare(b.household.id));
  return { real, samples };
}

/**
 * True when every sample has a gallery: bundled art, an intentional empty gallery, or a verified
 * Space read. A sample with none has lost its gallery, and Browse says so. Priya's empty gallery
 * counts as loaded.
 */
export function sampleMediaRead(samples: BrowseItem[]): boolean {
  return (
    samples.length > 0 &&
    samples.every((item) => Boolean(item.household.odp_did || item.household.sample_media))
  );
}
