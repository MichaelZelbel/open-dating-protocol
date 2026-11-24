// One place for the operator's details, so the legal pages can never disagree.
// Same operator as teachitonce.com and Ownward Studio; the company number and director were
// checked on the Companies House register on 22 September 2026.
export const OPERATOR = {
  name: "Zelbel Limited",
  street: "69 Great Hampton Street",
  city: "Birmingham, B18 6EW",
  country: "United Kingdom",
  director: "Michael Zelbel",
  register: "Companies House, England and Wales",
  number: "05981833",
  email: "support@ownward.studio",
};

export const LEGAL_UPDATED = "17 November 2026";

/** The privacy policy has its own date, because it changed after the imprint and cookie policy. */
export const PRIVACY_UPDATED = "24 November 2026";

/** The version of the terms of use that sign-up records as accepted (a date, as the database expects). */
export const TERMS_VERSION = "2026-11-23";
export const TERMS_UPDATED = new Date(`${TERMS_VERSION}T00:00:00Z`).toLocaleDateString("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
