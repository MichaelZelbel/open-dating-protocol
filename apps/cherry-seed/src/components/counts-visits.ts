import { settings } from "@/config/settings";

/**
 * Whether this site counts visits and remembers who sent a visitor, which it asks about first.
 * Only Cherishly's own site does: its host puts the statistics script on every page. An app
 * somebody else runs from this code has neither, so it has nothing to ask.
 */
export const countsVisits = () => settings().legal === "cherishly";
