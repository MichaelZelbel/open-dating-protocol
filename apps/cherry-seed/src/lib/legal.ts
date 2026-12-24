// One place for the operator's details, so the legal pages can never disagree.
// Same operator as teachitonce.com and Ownward Studio; the company number and director were
// checked on the Companies House register on 22 September 2026. The contact address is the site's
// support address (settings().supportEmail), the one every page names.
export const OPERATOR = {
  name: "Zelbel Limited",
  street: "69 Great Hampton Street",
  city: "Birmingham, B18 6EW",
  country: "United Kingdom",
  director: "Michael Zelbel",
  register: "Companies House, England and Wales",
  number: "05981833",
};

export const LEGAL_UPDATED = "23 December 2026";

/** The cookie policy has its own date, because it changed after the imprint. */
export const COOKIES_UPDATED = "23 December 2026";

/** The privacy policy has its own date, because it changed after the imprint and cookie policy. */
export const PRIVACY_UPDATED = "24 December 2026";

/** The version of the terms of use that sign-up records as accepted (a date, as the database expects). */
export const TERMS_VERSION = "2026-12-24";
export const TERMS_UPDATED = new Date(`${TERMS_VERSION}T00:00:00Z`).toLocaleDateString("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
