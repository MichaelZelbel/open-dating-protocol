import type { Home, HomeConfig } from "../_shared/homes.ts";
import type { HomeEndpoints } from "../_shared/owner-spaces.ts";

/**
 * The home that holds the server's shared Space: the legacy shared-Space links and the ten
 * sample profiles live there, not on the primary. It is the public home whenever the brand
 * lists one; a brand without a public home (the open-source export) uses its primary.
 * Where new members are placed is a separate question and stays the primary.
 */
export function sharedSpaceHome(config: HomeConfig): Home {
  return config.homes.find((home) => home.id === "open-dating") ?? config.primary;
}

export const sharedSpaceEndpoints = (config: HomeConfig): HomeEndpoints => sharedSpaceHome(config).endpoints;
