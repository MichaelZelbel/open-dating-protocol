// The database functions that put a profile's text (or a report about it) in the queue for the
// automatic check. Both doors read this one list: the app runs the extensions' after-save hook after
// them (src/lib/cherishly/api.ts), and the assistant door waits for the check after them
// (src/routes/mcp.ts). A function added to one door's path is added here once, so they cannot drift.
//
// Not on this list, and queued by their own paths: portable interests saved through odp-managed
// (the door sets profileWritten in src/routes/mcp.ts), a profile created through the profile home's
// create-profile operation (the same), and the app's finishWizard (src/lib/cherishly/api.ts). The profile
// home's change operation names the function it runs, and the door looks that name up here.
export const CHECK_QUEUING_FUNCTIONS: ReadonlySet<string> = new Set([
  "create_listing",
  "edit_listing",
  "update_profile",
  "update_partner",
  "report_household",
]);

export const queuesCheck = (fn: string): boolean => CHECK_QUEUING_FUNCTIONS.has(fn);
