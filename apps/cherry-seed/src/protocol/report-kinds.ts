// Why a member reports a profile (SPEC "Block and report"). The database checks the same list in
// `report_household` (db/migrations/0073_report_reasons.sql) and writes the label into the email
// support gets, so the app, the assistant door and the database agree on the words.

export const REPORT_KINDS = ["harassment", "hate", "fake", "underage", "selling", "other"] as const;

export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  harassment: "Harassment or unwanted sexual messages",
  hate: "Hate or slurs",
  fake: "A fake profile or a scam",
  underage: "Someone who may be under 18",
  selling: "Selling something",
  other: "Something else",
};

/** Only "Something else" needs words; every other reason says enough on its own. */
export function reportNeedsWords(kind: ReportKind): boolean {
  return kind === "other";
}

export function isReportKind(v: unknown): v is ReportKind {
  return typeof v === "string" && (REPORT_KINDS as readonly string[]).includes(v);
}
