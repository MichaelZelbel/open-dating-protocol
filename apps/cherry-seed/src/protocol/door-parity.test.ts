// The guard behind "the assistant can do everything a person can" (SPEC, 2026-11-25): every action
// the app has is either a tool on the door, only a person's (with the reason in human-only.ts), not
// an action at all (with the reason), or a named gap that is still to be built. A new app action
// that is not written down here fails this test.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLS } from "./mcp";
import { actionSchema } from "./actions";
import { HUMAN_ONLY } from "./human-only";

type Entry =
  { tool: string | string[] } | { humanOnly: string } | { notAnAction: string } | { gap: string };

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// The closed parts (src/closed/*) write down their own actions in door-parity.map.ts next to them,
// so this file names nothing that only the closed code has.
const CLOSED = import.meta.glob<{
  DOOR_MAP?: Record<string, Entry>;
  DOOR_ALSO?: Record<string, Entry>;
}>("../closed/*/door-parity.map.ts", {
  eager: true,
});
const closedEntries = Object.assign({}, ...Object.values(CLOSED).map((m) => m.DOOR_MAP ?? {}));
const closedAlso = Object.assign({}, ...Object.values(CLOSED).map((m) => m.DOOR_ALSO ?? {}));

const OPEN_MAP: Record<string, Entry> = {
  // src/lib/cherishly/api.ts
  invalidateSpaceIndex: { notAnAction: "A cache the app keeps for itself." },
  forgetIntimateTags: { notAnAction: "The same, emptied when somebody signs out." },
  loadBrowse: { tool: ["find_matching_profiles", "get_profile", "list_likes"] },
  runAction: { notAnAction: "The carrier of the actions below, not an action." },
  finishWizard: {
    tool: "create_profile",
  },
  signUp: { humanOnly: HUMAN_ONLY["signUp"]! },
  resendConfirmation: { humanOnly: HUMAN_ONLY["resendConfirmation"]! },
  signIn: { humanOnly: HUMAN_ONLY["signIn"]! },
  requestSignInCode: { humanOnly: HUMAN_ONLY["signIn"]! },
  verifySignInCode: { humanOnly: HUMAN_ONLY["signIn"]! },
  signInWithProvider: { humanOnly: HUMAN_ONLY["signIn"]! },
  myIdentities: { notAnAction: "Reads which sign-in methods the login is linked to." },
  finishSignUp: { humanOnly: HUMAN_ONLY["signUp"]! },
  signOut: { humanOnly: HUMAN_ONLY["signOut"]! },
  signOutEverywhere: { humanOnly: HUMAN_ONLY["signOutEverywhere"]! },
  requestPasswordReset: { humanOnly: HUMAN_ONLY["requestPasswordReset"]! },
  setNewPassword: { humanOnly: HUMAN_ONLY["setNewPassword"]! },
  hasSession: { notAnAction: "Asks the browser whether it is signed in." },
  pendingInvite: { notAnAction: "Browser storage of a link opened before signing up." },
  clearPendingInvite: { notAnAction: "Browser storage of a link opened before signing up." },
  deleteAccount: { humanOnly: HUMAN_ONLY["deleteAccount"]! },
  leaveCherishly: { humanOnly: HUMAN_ONLY["deleteAccount"]! },
  lookAtLeaving: { notAnAction: "Reads what the person is told before they leave or delete." },
  myInvites: { tool: "get_partner_invites" },
  inviteInfo: { tool: "get_partner_invite" },
  acceptInvite: { tool: "accept_partner_invite" },
  rotateKey: { humanOnly: HUMAN_ONLY["rotateKey"]! },
  listConversations: { tool: "list_conversations" },
  readMessages: { tool: "read_messages" },
  sendMessage: { tool: "send_message" },
  markRead: { tool: "mark_conversation_read" },
  listEarlierChats: { tool: "list_conversations" },
  readEarlierChat: { tool: "read_messages" },
  noteEarlierChat: { tool: "note_earlier_chat" },
  blockHousehold: { tool: "block_profile" },
  unblockHousehold: { tool: "unblock_profile" },
  myBlocks: { tool: "list_blocked_profiles" },
  reportHousehold: { tool: "report_profile" },
  setEmailNotifications: { tool: ["get_email_notifications", "set_email_notifications"] },
  squarePicture: { notAnAction: "Crops a file in the browser before an upload." },
  squareOrFail: { notAnAction: "Crops a file in the browser before an upload." },
  uploadPicture: { tool: "add_profile_picture" },
  setPictureKind: { tool: "change_profile_picture_kind" },
  removePicture: { tool: "remove_profile_media" },
  // src/lib/open-dating/*.ts
  fetchAppId: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  ownProfileSpaceUri: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  spaceConfig: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  configuredHome: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  bringingAccount: { notAnAction: "Tells which page the person is on; it changes nothing." },
  oauthClient: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  clientMetadata: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  appId: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  primarySpaceUri: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  appName: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  requireOwnerSpace: { notAnAction: "A check the app makes before it writes." },
  assertLinkedDid: { notAnAction: "A check the app makes before it writes." },
  assertPortableOwner: { notAnAction: "A check the app makes before it writes." },
  validTiming: { notAnAction: "A check the app makes before it writes." },
  validateDatingRecord: { notAnAction: "A check the app makes before it writes." },
  validateListingTarget: { notAnAction: "A check the app makes before it writes." },
  requireRecordIdentity: { notAnAction: "A check the app makes before it writes." },
  householdForWrite: { notAnAction: "Builds a record from what a person already saved." },
  listingForWrite: { notAnAction: "Builds a record from what a person already saved." },
  profileRecord: { notAnAction: "Builds a record from what a person already saved." },
  listingRecord: { notAnAction: "Builds a record from what a person already saved." },
  stableMemberKey: { notAnAction: "Builds a record from what a person already saved." },
  profileUri: { notAnAction: "Builds a record from what a person already saved." },
  listingUri: { notAnAction: "Builds a record from what a person already saved." },
  overlayOwnSpaceProfile: { notAnAction: "Builds a record from what a person already saved." },
  bindPortableProfile: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  refreshPortableProjection: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  migrateExistingProfile: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  ensureCherishlyListing: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  removeMovedLegacyPicture: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  syncPortableFromState: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  savePortableProfile: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  restoreSpace: {
    notAnAction: "Part of what saving a profile does behind the scenes; the profile tools run it.",
  },
  readMediaDraft: {
    notAnAction: "Browser-side handling of a picture or video before it is saved.",
  },
  writeMediaDraft: {
    notAnAction: "Browser-side handling of a picture or video before it is saved.",
  },
  releaseGallery: {
    notAnAction: "Browser-side handling of a picture or video before it is saved.",
  },
  videoDurationMs: {
    notAnAction: "Browser-side handling of a picture or video before it is saved.",
  },
  videoPoster: { notAnAction: "Browser-side handling of a picture or video before it is saved." },
  leadsFromNew: {
    notAnAction: "Not an action, a helper: tells the picture editor which new picture leads.",
  },
  makeMainPicture: {
    tool: "reorder_profile_media",
  },
  kindOfNewPicture: {
    notAnAction: "Not an action, a helper: the kind a new picture will be saved with.",
  },
  setKindOfNewPicture: {
    notAnAction: "Not an action, a helper: the kind a new picture will be saved with.",
  },
  toRecordKind: {
    notAnAction: "Not an action, a helper: converts a picture kind to its record spelling.",
  },
  fromRecordKind: {
    notAnAction: "Not an action, a helper: converts a record's picture kind back.",
  },
  readOwnerMedia: { notAnAction: "Shows a picture in the browser." },
  sampleMediaBase: { notAnAction: "Shows a picture in the browser." },
  sampleMediaUrl: { notAnAction: "Shows a picture in the browser." },
  readSampleManifest: { notAnAction: "Shows a picture in the browser." },
  fetchSampleMedia: { notAnAction: "Shows a picture in the browser." },
  withSampleMedia: { notAnAction: "Shows a picture in the browser." },
  // a dating account of the member's own
  goToHome: { humanOnly: HUMAN_ONLY["signIn"]! },
  finishReturn: { humanOnly: HUMAN_ONLY["signIn"]! },
  claimPerson: { humanOnly: HUMAN_ONLY["signIn"]! },
  sharedSpacePermission: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  accountScope: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  labClientMetadata: {
    notAnAction: "Reads the app's own settings or builds its sign-in client data.",
  },
  returnAddress: { notAnAction: "Reads the app's own settings or builds its sign-in client data." },
  holdAccountReturn: {
    notAnAction: "Keeps track of the way to the page of an account's home and back.",
  },
  takeAccountReturn: {
    notAnAction: "Keeps track of the way to the page of an account's home and back.",
  },
  noteLeaving: { notAnAction: "Keeps track of the way to the page of an account's home and back." },
  clearLeaving: {
    notAnAction: "Keeps track of the way to the page of an account's home and back.",
  },
  cameBackEmptyHanded: {
    notAnAction: "Keeps track of the way to the page of an account's home and back.",
  },
  placesToTry: { notAnAction: "Names the homes the account chooser offers; it changes nothing." },
  accountHomes: { notAnAction: "Names the homes the account chooser offers; it changes nothing." },
  myDatingAccount: { notAnAction: "Knows whose dating account it is, and says so." },
  useDatingAccount: { notAnAction: "Knows whose dating account it is, and says so." },
  rememberedOwnAccount: { notAnAction: "Knows whose dating account it is, and says so." },
  ownAccountRefusal: { notAnAction: "Knows whose dating account it is, and says so." },
  noteOwnAccountOpen: { notAnAction: "Knows whose dating account it is, and says so." },
  forgetOwnAccount: { notAnAction: "Knows whose dating account it is, and says so." },
  forgetOpenAccount: { notAnAction: "Knows whose dating account it is, and says so." },
  tellAccountChanged: { notAnAction: "Knows whose dating account it is, and says so." },
  accountShut: { notAnAction: "Knows whose dating account it is, and says so." },
  ownPasswordSentence: { notAnAction: "Knows whose dating account it is, and says so." },
  dropPermission: { notAnAction: "Part of signing out, hiding a profile or deleting the account." },
  removeOurListing: {
    notAnAction: "Part of signing out, hiding a profile or deleting the account.",
  },
  stopSharing: { notAnAction: "Part of signing out, hiding a profile or deleting the account." },
  endSpaces: { notAnAction: "Part of signing out, hiding a profile or deleting the account." },
  deleteChats: { humanOnly: HUMAN_ONLY["deleteAccount"]! },
  stopReadingChats: { notAnAction: "Part of leaving or deleting the account." },
  deleteProfile: { humanOnly: HUMAN_ONLY["deleteAccount"]! },
  homeCall: { notAnAction: "Part of connecting an account of the member's own." },
  readSharing: { notAnAction: "Part of connecting an account of the member's own." },
  sharedWith: { notAnAction: "Part of connecting an account of the member's own." },
  shareWithApp: { notAnAction: "Part of connecting an account of the member's own." },
  findProfile: { notAnAction: "Builds a record from what a person already saved." },
  otherListing: { notAnAction: "Builds a record from what a person already saved." },
  readyAnswers: { notAnAction: "Builds a record from what a person already saved." },
  draftFromFound: { notAnAction: "Builds a record from what a person already saved." },
  withoutFoundIds: { notAnAction: "Builds a record from what a person already saved." },
  profileWithAnswers: { notAnAction: "Builds a record from what a person already saved." },
  bringInMyChats: {
    notAnAction: "Reads the member's own account while the app is open; nobody asks for it.",
  },
  useChatLook: { notAnAction: "Says how that reading stands; it changes nothing." },
  readGallery: { tool: "list_profile_media" },
  readOwnerGallery: {
    notAnAction: "Shows authorized profile media to its viewer; it changes nothing.",
  },
  saveGallery: {
    tool: [
      "add_profile_picture",
      "add_profile_video",
      "remove_profile_media",
      "reorder_profile_media",
      "change_profile_picture_kind",
    ],
  },
  readProfileHomes: {
    tool: "get_profile_home",
  },
  saveBackup: { tool: "set_profile_backup" },
  buildSpaceBackup: { notAnAction: "Builds the download file for downloadSpaceBackup." },
  downloadSpaceBackup: { tool: "download_profile" },
  downloadManagedRecovery: { humanOnly: HUMAN_ONLY["downloadRecoveryFile"]! },
  signInAgain: { humanOnly: HUMAN_ONLY["signIn"]! },
  readProfileSharing: {
    gap: "Sharing the profile with other apps needs a key operation on the server.",
  },
  saveProfileSharing: {
    gap: "Sharing the profile with other apps needs a key operation on the server.",
  },
  deletePortableProfile: {
    gap: "Deleting the portable profile needs a key operation on the server.",
  },
  copyChatsSoon: {
    notAnAction: "Asks the server to write waiting chat copies now, not in a minute.",
  },
  keepChatCopies: { notAnAction: "Writes the owner's waiting chat copies while the app is open." },
  // src/lib/cherishly/intimate-tags.ts
  myIntimateTags: { tool: "get_intimate_tag_settings" },
  saveIntimateTags: { tool: "change_profile" },
  withoutIntimateTags: {
    notAnAction: "Strips the private tags from a profile before it is shown.",
  },
  withIntimateTags: { notAnAction: "Adds the private tags to a profile before it is shown." },
  scopeIntimateSettings: { notAnAction: "Narrows settings to what the profile offers." },
  // actions.ts
  sendLike: { tool: "send_like" },
  answerLike: { tool: "reply_to_like" },
  withdrawLike: { tool: "withdraw_like" },
  createListing: { tool: "create_profile" },
  editListing: { tool: "change_profile" },
  removeListing: { tool: "hide_profile" },
  turnBackOn: { tool: "show_profile" },
  setMandate: { humanOnly: HUMAN_ONLY["setMandate"]! },
  verifyPerson: { humanOnly: HUMAN_ONLY["verifyPerson"]! },
  updateProfile: { tool: "update_my_details" },
  updatePartner: { tool: "update_partner_details" },
};

const MAP: Record<string, Entry> = { ...OPEN_MAP, ...closedEntries };

// Things a person does that are not exported functions of the files above.
const ALSO: Record<string, Entry> = {
  ...closedAlso,
  downloadRecoveryFile: { humanOnly: HUMAN_ONLY["downloadRecoveryFile"]! },
  robotCheck: { humanOnly: HUMAN_ONLY["robotCheck"]! },
  "profile home and backup": {
    tool: ["get_profile_home", "set_profile_backup"],
  },
  "download profile and pictures": {
    tool: "download_profile",
  },
};

/**
 * The modules of one closed part that act on the database for a person: every file called `api.ts`
 * or ending in `-api.ts` (the Together Test's `together-keep-api.ts` was missed when only `api.ts`
 * was read, issue #298), and every other source file that calls the app's own database client, `db().rpc`, `.from`, `.functions` or `.storage`, itself
 * (the door's server code reaches the database through the door, not the app's client).
 */
export function closedActionFiles(dir: string): string[] {
  return readdirSync(dir).filter((f) => {
    if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f) || /\.extension\.tsx?$/.test(f)) return false;
    if (/(^|-)api\.ts$/.test(f)) return true;
    return /\bdb\(\)\.(?:rpc|from|functions|storage)\b/.test(readFileSync(join(dir, f), "utf8"));
  });
}

/** The names that must be written down: every exported function of the app's action files and every action type. */
export function appActions(): string[] {
  // Every module a person's action can live in: the app's own, and everything under open-dating.
  const files = ["lib/cherishly/api.ts", "lib/cherishly/intimate-tags.ts"];
  for (const f of readdirSync(join(ROOT, "lib", "open-dating")))
    if (f.endsWith(".ts") && !f.endsWith(".test.ts")) files.push(`lib/open-dating/${f}`);
  const closed = join(ROOT, "closed");
  if (existsSync(closed))
    for (const dir of readdirSync(closed))
      for (const f of closedActionFiles(join(closed, dir))) files.push(`closed/${dir}/${f}`);
  const names = new Set<string>();
  for (const file of files) {
    const text = read(file);
    for (const m of text.matchAll(/^export (?:async )?function (\w+)/gm)) names.add(m[1]!);
    for (const m of text.matchAll(
      /^export const (\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|\w+\s*=>)/gm,
    ))
      names.add(m[1]!);
    for (const m of text.matchAll(/^export \{([^}]*)\}/gm))
      for (const part of m[1]!.split(",")) {
        const name = part
          .trim()
          .replace(/^type\s.*/, "")
          .split(/\s+as\s+/)
          .pop();
        if (name) names.add(name);
      }
  }
  for (const option of actionSchema.options) names.add(option.shape.type.value);
  return [...names];
}

export function checkParity(
  actions: string[],
  map: Record<string, Entry>,
  also: Record<string, Entry>,
  toolNames: string[],
): void {
  const missing = actions.filter((a) => !(a in map));
  if (missing.length)
    throw new Error(
      `add ${missing.map((m) => `\`${m}\``).join(", ")} to MAP in door-parity.test.ts: give it a tool or a humanOnly reason`,
    );
  for (const [name, entry] of Object.entries({ ...map, ...also })) {
    if ("tool" in entry)
      for (const tool of [entry.tool].flat())
        if (!toolNames.includes(tool))
          throw new Error(`${name} names the tool ${tool}, which the door does not have`);
    for (const reason of ["humanOnly", "notAnAction", "gap"] as const)
      if (reason in entry && !(entry as Record<string, string>)[reason]!.trim())
        throw new Error(`${name} needs a reason`);
  }
  const stale = Object.keys(map).filter((k) => !actions.includes(k));
  if (stale.length) throw new Error(`MAP names ${stale.join(", ")}, which the app no longer has`);
}

const toolNames = () => TOOLS.map((t) => t.name);

describe("the door has what the app has", () => {
  it("covers every app action", () => {
    checkParity(appActions(), MAP, ALSO, toolNames());
  });

  it("fails on an action nobody wrote down", () => {
    expect(() => checkParity([...appActions(), "madeUpAction"], MAP, ALSO, toolNames())).toThrow(
      "add `madeUpAction` to MAP in door-parity.test.ts: give it a tool or a humanOnly reason",
    );
  });

  it("fails on a tool the door does not have", () => {
    expect(() => checkParity(["x"], { x: { tool: "no_such_tool" } }, {}, toolNames())).toThrow(
      "no_such_tool",
    );
  });

  it("keeps the person-only list as decided", () => {
    expect(Object.keys(HUMAN_ONLY).sort()).toEqual(
      [
        "signUp",
        "resendConfirmation",
        "signIn",
        "signOut",
        "signOutEverywhere",
        "requestPasswordReset",
        "setNewPassword",
        "deleteAccount",
        "rotateKey",
        "downloadRecoveryFile",
        "verifyPerson",
        "setMandate",
        "robotCheck",
      ].sort(),
    );
    for (const reason of Object.values(HUMAN_ONLY)) expect(reason.trim()).not.toBe("");
  });

  it("names every gap, so none grows quietly", () => {
    const gaps = Object.entries({ ...MAP, ...ALSO })
      .filter(([, e]) => "gap" in e)
      .map(([n]) => n)
      .sort();
    expect(gaps).toEqual(
      ["deletePortableProfile", "readProfileSharing", "saveProfileSharing"].sort(),
    );
  });

  it("has no person-only action reachable by a tool", () => {
    for (const name of Object.keys(HUMAN_ONLY)) {
      const entry = MAP[name] ?? ALSO[name];
      expect(entry && "humanOnly" in entry).toBe(true);
    }
  });
});
