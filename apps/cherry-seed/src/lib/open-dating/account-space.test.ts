import { describe, expect, it } from "vitest";
import {
  deleteChats,
  deleteProfile,
  endSpaces,
  PrivateProfile,
  readSharing,
  removeOurListing,
  sharedWith,
  shareWithApp,
  stopReadingChats,
  stopSharing,
} from "./account-space";
import { DatingSpace, type SpaceTransport } from "./space";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const SPACE = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;
const MEMBERS = "com.atproto.memberspace.policy";
const US = "https://accounts.home.example/apps/cherishly";
const OTHER = "https://accounts.home.example/apps/standby";

/** A home that answers from `answers` and remembers what was sent to it. */
function home(answers: Record<string, unknown>) {
  const sent: { call: string; body: unknown }[] = [];
  const request: SpaceTransport = async (path, init) => {
    const call = new URL(path, "https://home.example").pathname.split(".").pop() ?? "";
    if (init?.body) sent.push({ call, body: JSON.parse(String(init.body)) });
    const answer = answers[call];
    if (answer instanceof Response) return answer.clone();
    return Response.json(answer ?? {});
  };
  return { request, sent };
}
const missing = Response.json({ error: "SpaceNotFound" }, { status: 400 });
const policy = (allowedApps?: string[], more = {}) => ({
  $type: MEMBERS,
  publicRead: true,
  publicWrite: false,
  ...(allowedApps ? { allowedApps } : {}),
  ...more,
});

describe("sharing the profile with this app", () => {
  it("adds this app and keeps every other app and setting", () => {
    expect(sharedWith(policy([OTHER], { publishPolicy: true }), US)).toEqual(
      policy([OTHER, US], { publishPolicy: true }),
    );
  });

  it("changes nothing when this app is on the list already, or every app may show it", () => {
    expect(sharedWith(policy([OTHER, US]), US)).toBeNull();
    expect(sharedWith(policy(), US)).toBeNull();
  });

  it("lets this app show a profile that is open but on no app's list", () => {
    expect(sharedWith(policy([]), US)).toEqual(policy([US]));
    expect(sharedWith(null, US)).toEqual(policy([US]));
  });

  it("never opens a profile that is shared with chosen people only", () => {
    expect(() => sharedWith({ $type: "com.atproto.personalspace.policy" }, US)).toThrow(
      PrivateProfile,
    );
    expect(() => sharedWith(policy([OTHER], { publicRead: false }), US)).toThrow(PrivateProfile);
    expect(() => sharedWith({ $type: "com.atproto.managedspace.policy" }, US)).toThrow(
      PrivateProfile,
    );
  });

  it("makes the Space when the account has none, and updates it when it has one", async () => {
    const empty = home({ getSpace: missing });
    const before = await readSharing(empty.request, DID);
    expect(before).toBeNull();
    await shareWithApp(empty.request, DID, before, US);
    expect(empty.sent).toEqual([
      {
        call: "createSpace",
        body: {
          spaceType: "com.opendatingprotocol.datingSpace",
          skey: "profile",
          policy: policy([US]),
        },
      },
    ]);
    const full = home({ getSpace: { space: SPACE, policy: policy([OTHER]) } });
    await shareWithApp(full.request, DID, await readSharing(full.request, DID), US);
    expect(full.sent).toEqual([
      { call: "updateSpace", body: { space: SPACE, policy: policy([OTHER, US]) } },
    ]);
  });

  it("does not take a home that fails for an account without a profile", async () => {
    const broken = home({ getSpace: Response.json({}, { status: 502 }) });
    await expect(readSharing(broken.request, DID)).rejects.toMatchObject({ status: 502 });
  });
});

describe("leaving the member's own account", () => {
  const listing = (createdBy: string) => ({
    $type: "com.opendatingprotocol.listing",
    profile: `${SPACE}/${DID}/com.opendatingprotocol.profile/self`,
    createdBy,
    headline: "Hello",
    meet: [{ value: "Woman" }],
    openTo: [{ value: "dating" }],
    where: [{ value: "call" }],
    timing: { kind: "open" },
    status: "on",
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  const connection = (request: SpaceTransport) => ({
    did: DID,
    request,
    space: new DatingSpace({ spaceUri: SPACE, pdsUrl: "https://home.example" }, request),
  });

  it("takes out only this app's listing", async () => {
    const own = listing("https://cherishly.love");
    const { request, sent } = home({
      listRecords: {
        records: [
          { rkey: "3aaaaaaaaaaaa", value: listing("https://standby.dating") },
          { rkey: "3bbbbbbbbbbbb", value: own },
        ],
      },
      getRecord: { value: own },
    });
    await removeOurListing(connection(request));
    expect(sent).toEqual([
      {
        call: "deleteRecord",
        body: {
          space: SPACE,
          repo: DID,
          collection: "com.opendatingprotocol.listing",
          rkey: "3bbbbbbbbbbbb",
        },
      },
    ]);
  });

  it("takes this app off the list and leaves the others", async () => {
    const { request, sent } = home({ getSpace: { policy: policy([OTHER, US]) } });
    await stopSharing(connection(request), [US]);
    expect(sent).toEqual([
      { call: "updateSpace", body: { space: SPACE, policy: policy([OTHER]) } },
    ]);
    const alone = home({ getSpace: { policy: policy([US]) } });
    await stopSharing(connection(alone.request), [US]);
    expect(alone.sent[0]?.body).toEqual({ space: SPACE, policy: policy([]) });
    const without = home({ getSpace: { policy: policy([OTHER]) } });
    await stopSharing(connection(without.request), [US]);
    expect(without.sent).toEqual([]);
  });

  it("takes the backup home off the chats, and leaves another reader and other settings", async () => {
    const chats = `at:space/${DID}/com.opendatingprotocol.chatSpace/chats`;
    const alone = home({ getSpace: { policy: policy([OTHER]) } });
    await stopReadingChats(connection(alone.request), [OTHER]);
    expect(alone.sent).toEqual([
      {
        call: "updateSpace",
        body: { space: chats, policy: policy([], { publicRead: false }) },
      },
    ]);
    const shared = home({ getSpace: { policy: policy([US, OTHER]) } });
    await stopReadingChats(connection(shared.request), [OTHER]);
    expect(shared.sent[0]?.body).toEqual({ space: chats, policy: policy([US]) });
    for (const nothing of [
      home({ getSpace: missing }),
      home({ getSpace: { policy: policy([]) } }),
    ]) {
      await stopReadingChats(connection(nothing.request), [OTHER]);
      expect(nothing.sent).toEqual([]);
    }
  });

  it("deletes the chats when there are any, and says so when the permission is an older one", async () => {
    const full = home({ getSpace: { policy: policy([]) } });
    await deleteChats(connection(full.request));
    expect(full.sent).toEqual([
      {
        call: "deleteSpace",
        body: { space: `at:space/${DID}/com.opendatingprotocol.chatSpace/chats` },
      },
    ]);
    // no chats: an older permission is good enough, because nothing is asked of it
    const none = home({ getSpace: missing });
    await deleteChats(connection(none.request));
    expect(none.sent).toEqual([]);
    const older = home({
      getSpace: { policy: policy([]) },
      deleteSpace: Response.json({ error: "ScopeMissingError" }, { status: 403 }),
    });
    await expect(deleteChats(connection(older.request))).rejects.toMatchObject({ status: 403 });
  });

  it("deletes the whole profile, what other apps wrote about it too", async () => {
    const left = new Map([
      ["com.opendatingprotocol.listing", ["one", "two"]],
      ["com.opendatingprotocol.profile", ["self"]],
    ]);
    const request: SpaceTransport = async (path, init) => {
      const url = new URL(path, "https://home.example");
      if (!init?.body)
        return Response.json({
          records: left.get(url.searchParams.get("collection")!)!.map((rkey) => ({ rkey })),
        });
      const { collection, rkey } = JSON.parse(String(init.body));
      left.set(
        collection,
        left.get(collection)!.filter((key) => key !== rkey),
      );
      return Response.json({});
    };
    await deleteProfile(connection(request));
    expect([...left.values()]).toEqual([[], []]);
    await deleteProfile(connection(home({ listRecords: missing }).request));
  });

  it("ends the intimate Spaces, also when one is gone already", async () => {
    const { request, sent } = home({ deleteSpace: missing });
    await endSpaces(request, ["at:space/one", "at:space/two"]);
    expect(sent.map(({ body }) => body)).toEqual([
      { space: "at:space/one" },
      { space: "at:space/two" },
    ]);
  });
});
