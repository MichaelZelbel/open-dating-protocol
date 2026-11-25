/** The CSS custom properties a preset sets; src/styles.css `:root` declares each with Cherishly's value. */
export const LOOK_VARS = [
  "--canvas",
  "--ink",
  "--ink-soft",
  "--accent",
  "--accent-ink",
  "--accent-2",
  "--gradient-start",
  "--gradient-end",
  "--sky-top",
  "--sky-mid",
  "--sky-bottom",
  "--sky-lilac",
  "--glow-rgb",
  "--blush",
  "--lilac",
  "--surface-2",
  "--wall",
  "--wood",
  "--line",
  "--line-strong",
  "--font-sans",
  "--font-display",
] as const;

export type LookVar = (typeof LOOK_VARS)[number];

export type Picture = { src: string; alt: string };

export type Preset = {
  id: string;
  name: string;
  vars: Record<LookVar, string>;
  logo: { small: string; large: string };
  icons: { favicon: string; icon192: string; appleTouch: string };
  /** Crawlers want an absolute address; an open preset's is on this site, so it stays relative. */
  socialCard: string;
  /** The front page hero stands one of these, picked at random. */
  figures: readonly [Picture, ...Picture[]];
  assistantFigure: Picture;
  finalFigure: Picture;
  supportEmail: string;
  /** The address the site's emails come from, named in "check your spam" texts; "" when unknown. */
  mailFrom: string;
  /** Where this site lives, for links that must work outside the page; "" when it is wherever it is served. */
  siteUrl: string;
  /** Only the Cherishly preset has one; an open preset needs the backend from the settings. */
  backend?: { url: string; publishableKey: string };
  /** Public Turnstile site key of this preset's own backend; open presets have none. */
  turnstileSiteKey?: string;
  /** Comma list of the providers ("google", "discord") enabled on this preset's own backend; open presets have none. */
  signInProviders?: string;
  /** "cherishly": the imprint and privacy pages are Cherishly's own; "operator": a short page naming the operator. */
  legal: "cherishly" | "operator";
};
