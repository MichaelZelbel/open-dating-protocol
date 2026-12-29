/**
 * The values the tests of the functions were written against, as an operator would set them. Cherishly has
 * them built in (brand-defaults.ts), so nothing changes there; an app made from this code base has none, and
 * its tests need them: `deno test -A --preload=supabase/functions/_shared/test-brand.ts supabase/functions`.
 * Never import this from a function.
 */
import { BRAND } from "./brand-defaults.ts";

Object.assign(BRAND, {
  appId: "cherishly",
  appName: "Cherishly",
  publicHome: {
    pdsUrl: "https://pds.opendatingprotocol.com",
    accounts: "https://accounts.opendatingprotocol.com",
    sharedSpace: "at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main",
    handleDomain: "pds.opendatingprotocol.com",
  },
  sampleCreator: "https://opendatingprotocol.com",
  sampleDidTemplate: "did:web:demo-NN.pds.opendatingprotocol.com",
});
