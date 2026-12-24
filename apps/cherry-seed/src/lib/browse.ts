// What Browse shows, split in two so the two can never be confused for each other: the real
// people a viewer is allowed to meet, and the fictional samples the server's allowlist names, which
// every visitor may read and which receive nothing (SPEC.md §13). The server decides who a viewer
// may see (SPEC.md §9: `sees_listing`), so the real board shows every other household's listing it
// handed over, minus the ones that are over or switched off; the browser filters nothing out by fit.
import { householdOfPerson, liveListingsOf, listingIsLive } from "@/protocol/ops";
import { fitsViewer } from "@/protocol/matching";
import type { Household, Listing, Place, State } from "@/protocol/types";

export type BrowseItem = { listing: Listing; household: Household; why?: string };
export type BrowseFilter = { kinds?: Household["kind"][]; where?: Place[] };

export function splitBrowse(
  state: State,
  now: Date,
  personId: string | null,
  filter: BrowseFilter = {},
): { real: BrowseItem[]; samples: BrowseItem[] } {
  const kinds = filter.kinds ?? [];
  const places = filter.where ?? [];
  const viewer = householdOfPerson(state, personId);
  const mine = viewer ? liveListingsOf(state, viewer, now) : [];
  const real = viewer
    ? state.listings
        .flatMap<BrowseItem>((listing) => {
          const household = state.households.find((h) => h.id === listing.household_id);
          if (
            !household ||
            household.sample ||
            household.id === viewer.id ||
            !listingIsLive(state, listing, now) ||
            (kinds.length > 0 && !kinds.includes(household.kind)) ||
            (places.length > 0 && !listing.where.some((place) => places.includes(place)))
          )
            return [];
          // The reason is only words for the card; it never decides what is shown.
          const fit = fitsViewer(listing, household, viewer, mine, state.choices?.open_to);
          return [{ listing, household, ...(fit.fits ? { why: fit.why } : {}) }];
        })
        .sort((a, b) => b.listing.last_confirmed_at.localeCompare(a.listing.last_confirmed_at))
    : [];
  const samples = state.listings
    .flatMap<BrowseItem>((listing) => {
      const household = state.households.find((h) => h.id === listing.household_id);
      if (
        !household?.sample ||
        !listingIsLive(state, listing, now) ||
        (kinds.length > 0 && !kinds.includes(household.kind)) ||
        (places.length > 0 && !listing.where.some((place) => places.includes(place)))
      )
        return [];
      return [{ listing, household }];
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
