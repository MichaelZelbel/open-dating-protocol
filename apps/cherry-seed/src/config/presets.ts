import type { Preset } from "./preset";

type PresetModules = Record<string, { default: Preset }>;

export type PresetCollection = { presets: Record<string, Preset>; defaultId: string };

/**
 * Gathers presets from modules by id. The default is "cherishly" when its file is present, otherwise
 * "cherry-seed", so a checkout without the brand preset still builds and runs.
 */
export function collectPresets(modules: PresetModules): PresetCollection {
  const presets: Record<string, Preset> = {};
  for (const m of Object.values(modules)) presets[m.default.id] = m.default;
  const defaultId = presets["cherishly"] ? "cherishly" : "cherry-seed";
  if (!presets[defaultId])
    throw new Error("No preset: src/config/presets/cherry-seed.ts is missing");
  return { presets, defaultId };
}

// A glob, never a static import: removing a preset file (the open export leaves out cherishly.ts)
// must not break the build.
export const { presets: PRESETS, defaultId: DEFAULT_PRESET_ID } = collectPresets(
  import.meta.glob<{ default: Preset }>("./presets/*.ts", { eager: true }),
);
