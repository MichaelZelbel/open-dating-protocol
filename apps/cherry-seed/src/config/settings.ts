import { DEFAULT_PRESET_ID, PRESETS } from "./presets";
import { LOOK_VARS, type Picture, type Preset } from "./preset";

type Env = Record<string, string | undefined>;

export const SIGNIN_PROVIDERS = ["google", "discord"] as const;
export type SignInProvider = (typeof SIGNIN_PROVIDERS)[number];
export const PROVIDER_LABEL: Record<SignInProvider, string> = {
  google: "Google",
  discord: "Discord",
};

/** A comma list to the known providers, in the order given; unknown names and repeats are dropped. */
export function parseProviders(list: string | undefined): SignInProvider[] {
  const out: SignInProvider[] = [];
  for (const raw of (list ?? "").split(",")) {
    const name = raw.trim().toLowerCase();
    const known = SIGNIN_PROVIDERS.find((p) => p === name);
    if (known && !out.includes(known)) out.push(known);
  }
  return out;
}

/** What the server gives the page: everything the browser needs to know about name, look and backend. Public values only. */
export type Settings = {
  preset: string;
  name: string;
  supportEmail: string;
  mailFrom: string;
  siteUrl: string;
  /** Who runs this site, shown on the imprint and privacy pages under an open preset. "" when not set. */
  operator: string;
  legal: Preset["legal"];
  /** CSS custom properties for `:root`. */
  vars: Record<string, string>;
  logo: Preset["logo"];
  icons: Preset["icons"];
  socialCard: string;
  figures: Preset["figures"];
  assistantFigure: Picture;
  finalFigure: Picture;
  /** Public by design: the backend address and its publishable key, never a secret key. */
  backendUrl: string;
  backendKey: string;
  /** Cloudflare Turnstile site key (public by design). "" turns the robot check off. */
  turnstileSiteKey: string;
  /** The "Continue with ..." buttons on the sign-in page, in order. Empty shows none. */
  signInProviders: SignInProvider[];
  /** The environment settings the backend still needs, empty when it is complete. */
  missing: string[];
};

const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const NAME_MAX = 80;

function text(value: string | undefined, max = 200): string {
  return (value ?? "").trim().slice(0, max);
}

/**
 * Resolves the settings. Precedence for the backend: the runtime `APP_SUPABASE_*` settings, then the
 * build-time `VITE_CHERISHLY_SUPABASE_*` (the factory's test copy), then the preset. The address and
 * the key are each resolved on their own.
 */
export function resolveSettings(
  env: Env,
  buildEnv: Env,
  presets: Record<string, Preset> = PRESETS,
  defaultId: string = DEFAULT_PRESET_ID,
): Settings {
  const preset = presets[text(env["APP_PRESET"])] ?? presets[defaultId];
  if (!preset) throw new Error("No preset available");
  const vars: Record<string, string> = {};
  for (const key of LOOK_VARS) vars[key] = preset.vars[key];
  const accent = text(env["APP_ACCENT"]);
  if (HEX_COLOUR.test(accent)) vars["--accent"] = accent;

  const backendUrl =
    text(env["APP_SUPABASE_URL"], 500) ||
    text(buildEnv["VITE_CHERISHLY_SUPABASE_URL"], 500) ||
    preset.backend?.url ||
    "";
  const backendKey =
    text(env["APP_SUPABASE_PUBLISHABLE_KEY"], 500) ||
    text(buildEnv["VITE_CHERISHLY_SUPABASE_PUBLISHABLE_KEY"], 500) ||
    preset.backend?.publishableKey ||
    "";
  // The check only helps against a backend whose Auth holds the matching secret: the brand default
  // applies while the backend is the preset's own; a set `APP_TURNSTILE_SITE_KEY` (even "") wins.
  const ownBackend = backendUrl === (preset.backend?.url ?? "") && Boolean(backendUrl);
  const turnstileSiteKey =
    env["APP_TURNSTILE_SITE_KEY"] !== undefined
      ? text(env["APP_TURNSTILE_SITE_KEY"], 100)
      : ownBackend
        ? (preset.turnstileSiteKey ?? "")
        : "";
  // Providers are switched on in the backend itself, so the brand default applies only to its own;
  // a set `APP_SIGNIN_PROVIDERS` (even "") wins.
  const signInProviders = parseProviders(
    env["APP_SIGNIN_PROVIDERS"] !== undefined
      ? env["APP_SIGNIN_PROVIDERS"]
      : ownBackend
        ? preset.signInProviders
        : "",
  );
  return {
    preset: preset.id,
    name: text(env["APP_NAME"], NAME_MAX) || preset.name,
    supportEmail: text(env["APP_SUPPORT_EMAIL"]) || preset.supportEmail,
    mailFrom: preset.mailFrom,
    siteUrl: preset.siteUrl,
    operator: text(env["APP_OPERATOR"]),
    legal: preset.legal,
    vars,
    logo: preset.logo,
    icons: preset.icons,
    socialCard: preset.socialCard,
    figures: preset.figures,
    assistantFigure: preset.assistantFigure,
    finalFigure: preset.finalFigure,
    backendUrl,
    backendKey,
    turnstileSiteKey,
    signInProviders,
    missing: [
      ...(backendUrl ? [] : ["APP_SUPABASE_URL"]),
      ...(backendKey ? [] : ["APP_SUPABASE_PUBLISHABLE_KEY"]),
    ],
  };
}

// The host's bindings (Cloudflare Workers) where `process.env` is not filled; src/server.ts stores them.
let hostEnv: Env = {};

export function setHostEnv(env: unknown): void {
  hostEnv = {};
  if (typeof env !== "object" || env === null) return;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") hostEnv[key] = value;
  }
}

/** The server's environment, read at each call so a request sees the settings of its moment. */
function runtimeEnv(): Env {
  const processEnv = (globalThis as { process?: { env?: Env } }).process?.env ?? {};
  return { ...hostEnv, ...processEnv };
}

declare global {
  interface Window {
    __APP_SETTINGS__?: Settings;
  }
}

/**
 * The settings of this page load. In the browser they are what the server wrote into the page head
 * (`window.__APP_SETTINGS__`, set before any module runs); on the server they come from the
 * environment of the request.
 */
export function settings(): Settings {
  if (typeof window !== "undefined" && window.__APP_SETTINGS__) return window.__APP_SETTINGS__;
  return resolveSettings(runtimeEnv(), import.meta.env as Env);
}

export function appName(): string {
  return settings().name;
}

/** The name as a lowercase word for file and command names: "City Walks" becomes "city-walks". */
export function appSlug(): string {
  return appName()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** The settings as the inline script that hands them to the browser. "<" is escaped so no value can close the script. */
export function settingsScript(s: Settings): string {
  return `window.__APP_SETTINGS__=${JSON.stringify(s).replace(/</g, "\\u003c")};`;
}

/** The `:root` rule that gives the first paint its colours and fonts. Values come from presets and a validated accent only. */
export function lookCss(s: Settings): string {
  const rules = Object.entries(s.vars)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  return `:root{${rules}}`;
}
