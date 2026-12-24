/**
 * Values an app can build in for itself. Every one is unset here: a setting that is missing is a plain
 * "<SETTING> is not set" error. The browser's twin is `src/lib/brand-defaults.ts`.
 */
export type Brand = Partial<{
  appId: string;
  appName: string;
  publicHome: { pdsUrl: string; accounts: string; sharedSpace: string; handleDomain: string };
  sampleCreator: string;
  /** `NN` stands for the two-digit sample number. */
  sampleDidTemplate: string;
}>;

export const BRAND: Brand = {};
