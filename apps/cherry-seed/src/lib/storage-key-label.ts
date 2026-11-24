import { appName } from "@/config/settings";

/**
 * How a local-storage key is shown to a visitor. The real keys carry the original brand name
 * (renaming them would sign people out), so under another name only the part after the
 * prefix is shown.
 */
export function storageKeyLabel(key: string): string {
  return appName() === "Cherishly" ? key : key.replace(/^cherishly-/, "…-");
}
