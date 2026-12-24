// Tests sit next to the pages they test in src/routes. TanStack's route scanner reads every file
// there as a page, and warned at every start and build that each test "does not export a Route".
// The scanner matches this pattern against each file and folder name and leaves out what matches.
export const ROUTE_FILE_IGNORE_PATTERN = "\\.(test|spec)\\.tsx?$";
