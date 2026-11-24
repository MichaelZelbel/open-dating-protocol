/**
 * Cherishly's own values for what other apps built from this code base set themselves.
 * The server's twin is `supabase/functions/_shared/brand-defaults.ts`; the open-source export
 * replaces both with stand-ins that leave every value unset.
 */
export const BRAND: Partial<{ appId: string; appName: string; pdsUrl: string; spaceUri: string }> = {
  appId: "cherishly",
  appName: "Cherishly",
  pdsUrl: "https://pds.opendatingprotocol.com",
  spaceUri: "at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main",
};
