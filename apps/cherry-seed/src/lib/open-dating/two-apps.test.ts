// One dating account, used in two apps that are both built from this code. Each keeps a listing of its own
// in the member's Space, and no save, repair or goodbye in one of them may touch the other's.
import { describe, expect, it } from "vitest";
import type { Listing } from "@/protocol/types";
import { removeOurListing } from "./account-space";
import { DatingSpace, LISTING_COLLECTION, PROFILE_COLLECTION, type OwnListings } from "./space";

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const SPACE = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;
const CHERISHLY = "https://cherishly.love";
const APP_A = "http://127.0.0.1:3000";
const APP_B = "https://walks.example.org";
const KEY = "3aaaaaaaaaaaa";

const listing = {
  id: "li_1",
  household_id: "hh_1",
  meet: ["Woman"],
  open_to: ["dating"],
  where: ["vrchat"],
  headline: "Hello",
  note: "",
  boundaries: [],
  when: { kind: "open" },
  status: "on",
  posted_via: "person",
  created_at: "2026-12-01T00:00:00.000Z",
  last_confirmed_at: "2026-12-01T00:00:00.000Z",
} as Listing;

/** The member's home: keeps every record as the text it was sent as, so "untouched" means every byte. */
function home() {
  const kept = new Map<string, string>();
  const request = async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://home.test");
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const at = (key: "collection" | "rkey") => String(url.searchParams.get(key) ?? body[key]);
    const place = `${at("collection")}/${at("rkey")}`;
    switch (url.pathname.split(".").at(-1)) {
      case "listRecords":
        return Response.json({
          records: [...kept]
            .filter(([key]) => key.startsWith(`${at("collection")}/`))
            .map(([key, value]) => ({ rkey: key.split("/")[1], value: JSON.parse(value) })),
        });
      case "getRecord":
        return kept.has(place)
          ? Response.json({ value: JSON.parse(kept.get(place)!) })
          : Response.json({ error: "RecordNotFound" }, { status: 404 });
      case "putRecord":
        kept.set(place, JSON.stringify(body["record"]));
        return Response.json({});
      case "deleteRecord":
        kept.delete(place);
        return Response.json({});
    }
    throw new Error(`Unexpected call: ${path}`);
  };
  const app = (origin: string, linked: string | null = null) => {
    let asked = 0;
    const own: OwnListings = { origin, linked: async () => (asked++, linked) };
    const space = new DatingSpace(
      { spaceUri: SPACE, pdsUrl: "https://home.example" },
      request,
      own,
    );
    return { did: DID, space, request, asked: () => asked };
  };
  const listings = () => [...kept].filter(([key]) => key.startsWith(LISTING_COLLECTION));
  const makers = () =>
    listings().map(([, value]) => (JSON.parse(value) as { createdBy: string }).createdBy);
  return { kept, app, listings, makers };
}
const uriOf = (rkey: string) => `${SPACE}/${DID}/${LISTING_COLLECTION}/${rkey}`;
/** A listing as every copy wrote it before it had an address of its own. */
const former = JSON.stringify({
  $type: LISTING_COLLECTION,
  profile: `${SPACE}/${DID}/${PROFILE_COLLECTION}/self`,
  createdBy: CHERISHLY,
  headline: "From before",
  meet: [{ value: "Woman" }],
  openTo: [{ value: "dating" }],
  where: [{ value: "vrchat" }],
  timing: { kind: "open" },
  status: "on",
  createdAt: "2026-11-01T00:00:00.000Z",
});

describe("one account in two apps", () => {
  it.each([[APP_A], [CHERISHLY]])(
    "saving and leaving in another app leaves the listing of %s as it is",
    async (first) => {
      const { app, listings, makers } = home();
      await app(first).space.saveListing(DID, listing);
      const [before] = listings();
      const b = app(APP_B);
      await b.space.saveListing(DID, { ...listing, headline: "Walks" });
      await b.space.saveListing(DID, { ...listing, headline: "Longer walks" });
      expect(makers()).toEqual([first, APP_B]);
      expect((await b.space.getListing(DID))?.["headline"]).toBe("Longer walks");
      expect(listings()[0]).toEqual(before);
      await expect(b.space.deleteListing(DID, before![0].split("/")[1]!)).rejects.toThrow(
        "another client",
      );
      await removeOurListing(b);
      expect(listings()).toEqual([before]);
      await b.space.deleteProfile(DID);
      expect(listings()).toEqual([before]);
    },
  );

  it("a listing of before counts as this app's own only when its database links to exactly that one", async () => {
    const { kept, app, listings, makers } = home();
    kept.set(`${LISTING_COLLECTION}/${KEY}`, former);
    for (const linked of [null, uriOf("3bbbbbbbbbbbb"), `${uriOf(KEY)}x`]) {
      const stranger = app(APP_B, linked);
      expect(await stranger.space.getListingEntry(DID)).toBeNull();
      await expect(stranger.space.deleteListing(DID, KEY)).rejects.toThrow("another client");
      await removeOurListing(stranger);
      expect(listings()).toEqual([[`${LISTING_COLLECTION}/${KEY}`, former]]);
    }
    const b = app(APP_B, uriOf(KEY));
    // what is read back carries the right address, so whatever is saved from it does too
    expect(await b.space.getListingEntry(DID)).toMatchObject({
      rkey: KEY,
      value: { createdBy: APP_B, headline: "From before" },
    });
    await b.space.saveListing(DID, listing);
    expect(listings()).toHaveLength(1);
    expect(makers()).toEqual([APP_B]);
    // and from now on it is this app's own without any link
    expect((await app(APP_B).space.getListingEntry(DID))?.rkey).toBe(KEY);
  });

  it("a listing of before is taken out by the app that links to it", async () => {
    const { kept, app, listings } = home();
    kept.set(`${LISTING_COLLECTION}/${KEY}`, former);
    await removeOurListing(app(APP_B, uriOf(KEY)));
    expect(listings()).toEqual([]);
  });

  it("asks the database for its link only where an older listing could be this app's", async () => {
    const { app } = home();
    const b = app(APP_B, uriOf(KEY));
    await b.space.saveListing(DID, listing);
    await b.space.getListing(DID);
    expect(b.asked()).toBe(0);
    const { app: other } = home();
    const cherishly = other(CHERISHLY, uriOf(KEY));
    await cherishly.space.saveListing(DID, listing);
    await cherishly.space.getListing(DID);
    await removeOurListing(cherishly);
    expect(cherishly.asked()).toBe(0);
  });
});
