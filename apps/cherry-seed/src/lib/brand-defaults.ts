/**
 * Values an app can build in for itself. Every one is unset here, so each comes from the settings
 * (see docs/self-host.md). The server's twin is `supabase/functions/_shared/brand-defaults.ts`.
 */
export const BRAND: Partial<{ appId: string; appName: string; pdsUrl: string; spaceUri: string }> = {};
