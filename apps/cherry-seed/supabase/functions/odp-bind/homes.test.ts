import assert from "node:assert/strict";
import { directoryEvents, checkedProfileHost, ProfileHostMismatch, profileHomes } from "./homes.ts";
import { isUnavailable, remoteProjection } from "./index.ts";
import { ownerSpaceUri, signAttestation, SpaceRequestError } from "../_shared/owner-spaces.ts";

const did = "did:plc:abcdefghijklmnopqrstuvwx";
const profileId = "a24a6538-0fa8-4e4a-a398-c4a9adef03ad";
const spaceUri = ownerSpaceUri(did);
const entry = { seq: 4, profileId, did, spaceUri, removed: false };
const appId = "cherishly";
const profiles = [{ rkey: "self", value: { $type: "com.opendatingprotocol.profile", displayName: "Fictional owner",
  kind: "single", example: true, people: [{ memberKey: "owner", name: "Sample", age: 30 }] } }];
const listing = { rkey: "2222222222222", value: { $type: "com.opendatingprotocol.listing", status: "on",
  profile: `${spaceUri}/${did}/com.opendatingprotocol.profile/self`, timing: { kind: "open" },
  createdBy: "https://meet.example.com", meet: [{ value: "anyone" }], where: [{ value: "vrchat" }] } };

Deno.test("directory resumes only its own sequence and a tombstone carries no identity", () => {
  const events = [entry, { seq: 7, profileId, removed: true }];
  assert.deepEqual(directoryEvents({ clientId: appId, cursor: 7, events }, 3, appId), events);
  assert.throws(() => directoryEvents({ clientId: "other-app", cursor: 7, events }, 3, appId));
  assert.throws(() => directoryEvents({ clientId: appId, cursor: 7, events }, 4, appId));
  assert.throws(() => directoryEvents({ clientId: appId, cursor: 8, events }, 3, appId));
  assert.throws(() => directoryEvents({ clientId: appId, cursor: 4, events: [{ ...entry, removed: true }] }, 3, appId));
  assert.throws(() => directoryEvents({ clientId: appId, cursor: 4, events: [{ ...entry, spaceUri: spaceUri + "/other" }] }, 3, appId));
});

Deno.test("configured homes use their own app identity and PDS origins", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const appJwk = { ...await crypto.subtle.exportKey("jwk", pair.privateKey), kid: "checked-key" };
  const primary = { accounts: "https://accounts.primary.example.com", pdsOrigins: ["https://pds.primary.example.com"],
    appId, feedToken: "first-secret-just-for-this-test", appJwk };
  const other = { ...primary, accounts: "https://accounts.peer.example.com", pdsOrigins: ["https://pds.peer.example.com"] };
  const [first, second] = profileHomes(JSON.stringify([primary, other]));
  assert.equal(checkedProfileHost(second, other.pdsOrigins[0]), other.pdsOrigins[0]);
  assert.throws(() => checkedProfileHost(first, other.pdsOrigins[0]), ProfileHostMismatch);
  assert.throws(() => profileHomes(JSON.stringify([primary, primary])));
  const signed = await signAttestation(did, second.identity.jwk, 0, second.identity.clientId);
  const body = JSON.parse(atob(signed.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
  assert.equal(body.iss, other.accounts + "/v1/apps/cherishly/client-metadata.json");
  assert.equal(body.aud, did + "#atproto_pds");
});

Deno.test("alpha app revocation and a verified host change differ from a temporary outage", () => {
  assert.equal(isUnavailable(new SpaceRequestError(400, "AppNotAuthorized", "owner profile read")), true);
  assert.equal(isUnavailable(new ProfileHostMismatch("owner moved")), true);
  assert.equal(isUnavailable(new SpaceRequestError(503, "Unavailable", "owner profile read")), false);
  assert.equal(isUnavailable(new Error("AT account DID document unavailable")), false);
});

Deno.test("a listing made by another app can appear in Browse only under its owner profile", async () => {
  assert.equal(await remoteProjection(did, spaceUri, profiles, [listing]), null);
  const projection = await remoteProjection(did, spaceUri, profiles, [listing], true);
  assert.equal(projection?.listingKey, listing.rkey);
  assert.equal((projection?.household as Record<string, unknown>)?.example, true);
  assert.deepEqual((projection?.listing as Record<string, unknown>)?.places, ["vrchat"]);
  assert.equal(await remoteProjection(did, spaceUri, profiles, [{ ...listing,
    value: { ...listing.value, profile: listing.value.profile + "/someone-else" } }], true), null);
});
