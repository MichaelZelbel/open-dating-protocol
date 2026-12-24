import { BRAND, type Brand } from "./brand-defaults.ts";

/** An app id is a plain lowercase word; it ends up in addresses and stored sharing choices. */
export const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;

/** A setting's value: the new name, then the old name, trimmed; empty counts as unset. */
export function setting(name: string, oldName?: string): string | undefined {
  for (const key of oldName ? [name, oldName] : [name]) {
    const value = Deno.env.get(key)?.trim();
    if (value) return value;
  }
  return undefined;
}

/** The setting, else the brand's value, else an error naming the setting. */
export function settingOrBrand(name: string, brandValue: string | undefined, oldName?: string): string {
  const value = setting(name, oldName) ?? brandValue;
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function appId(brand: Brand = BRAND): string {
  const id = settingOrBrand("ODP_APP_ID", brand.appId);
  if (!APP_ID.test(id)) throw new Error("ODP_APP_ID must be a lowercase word of 2 to 41 letters, digits or dashes");
  return id;
}

/** The app's name in a sentence a member reads. Without the setting (`ODP_APP_NAME`, as at the site) and
 * without a brand it is "this app": no answer ever fails, or names another app, for want of a name. */
export const appName = (brand: Brand = BRAND): string => setting("ODP_APP_NAME") ?? brand.appName ?? "this app";

/** The secrets. Each reads its neutral name first and still honours the old `ODP_CHERISHLY_*` name. */
export const appJwkSecret = () => setting("ODP_APP_JWK", "ODP_CHERISHLY_APP_JWK");
export const feedToken = () => setting("ODP_FEED_TOKEN", "ODP_CHERISHLY_FEED_TOKEN");
export const webhookToken = () => setting("ODP_WEBHOOK_TOKEN", "ODP_CHERISHLY_WEBHOOK_TOKEN");
export const profileHomesSecret = () => setting("ODP_PROFILE_HOMES", "ODP_CHERISHLY_PROFILE_HOMES");
