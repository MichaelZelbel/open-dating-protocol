/**
 * Cherishly's own values for settings that other apps built from this code base set themselves.
 * A setting that is set always wins; a missing setting with no value here is a plain
 * "<SETTING> is not set" error. The open-source export replaces this file with `BRAND = {}`.
 * The browser's twin is `src/lib/brand-defaults.ts`.
 */
export type Brand = Partial<{
  appId: string;
  appName: string;
  publicHome: { pdsUrl: string; accounts: string; sharedSpace: string; handleDomain: string };
  sampleCreator: string;
  /** `NN` stands for the two-digit sample number. */
  sampleDidTemplate: string;
}>;

export const BRAND: Brand = {
  appId: "cherishly",
  appName: "Cherishly",
  publicHome: {
    pdsUrl: "https://pds.opendatingprotocol.com",
    accounts: "https://accounts.opendatingprotocol.com",
    sharedSpace: "at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main",
    handleDomain: "pds.opendatingprotocol.com",
  },
  sampleCreator: "https://opendatingprotocol.com",
  sampleDidTemplate: "did:web:demo-NN.pds.opendatingprotocol.com",
};
