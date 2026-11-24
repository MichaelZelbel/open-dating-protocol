import { appName } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { db } from "@/lib/cherishly/client";
import { hasSession } from "@/lib/cherishly/api";
import { LAB_ENABLED, requireOwnerSpace, restoreSpace } from "@/lib/open-dating/auth";
import { validTiming } from "@/lib/open-dating/bridge";
import { bindPortableProfile, deletePortableProfile, ensureCherishlyListing, migrateExistingProfile, refreshPortableProjection, removeMovedLegacyPicture } from "@/lib/open-dating/bridge";
import { useDemo } from "@/state/demo";

// A repair page, linked from nowhere: members never need it. Where a profile is kept, the backup
// choice and both downloads live in account settings (src/components/ProfileHomeSettings.tsx).
// What remains here is the one-off repair of an older, separately connected profile.
export const Route = createFileRoute("/open-dating")({
  head: () => ({ meta: [{ title: `Portable profile settings | ${appName()}` }] }),
  component: OpenDatingAccount,
});

function OpenDatingAccount() {
  const { reload, notify } = useDemo();
  const [connected, setConnected] = useState<string | null>(null);
  const [profileExists, setProfileExists] = useState(false);
  const [listingOff, setListingOff] = useState(false);
  const [linked, setLinked] = useState(false);
  const [hasCherishlyListing, setHasCherishlyListing] = useState(false);
  const [needsKeys, setNeedsKeys] = useState(false);
  const [spacePeople, setSpacePeople] = useState<string[]>([]);
  const [spaceMembers, setSpaceMembers] = useState<{ name: string; key: string }[]>([]);
  const [selectedMemberKey, setSelectedMemberKey] = useState("");
  const [legacyName, setLegacyName] = useState("");
  const [legacyAbout, setLegacyAbout] = useState("");
  const [legacyPeople, setLegacyPeople] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [hostAvailable, setHostAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    void hasSession().then(async (authenticated) => {
      setSignedIn(authenticated);
      if (!authenticated) return;
      setHostAvailable(true);
      const connection = await restoreSpace();
      if (!connection) return;
      setConnected(connection.did);
      const profile = await connection.space.getProfile(connection.did);
      setProfileExists(Boolean(profile));
      const ownListing = await connection.space.getListingEntry(connection.did);
      setListingOff(Boolean(ownListing && ownListing.value["status"] !== "on"));
      const people = Array.isArray(profile?.["people"]) ? profile["people"] as Record<string, unknown>[] : [];
      const keys = people.map((person) => person["memberKey"]);
      setNeedsKeys(Boolean(profile) && (!people.length || keys.some((key) => typeof key !== "string" || !key) || new Set(keys).size !== keys.length));
      setSpacePeople(people.map((person) => typeof person["name"] === "string" ? person["name"] : "Unnamed member"));
      setSpaceMembers(people.map((person) => ({
        name: typeof person["name"] === "string" ? person["name"] : "Unnamed member",
        key: typeof person["memberKey"] === "string" ? person["memberKey"] : "",
      })));
      if (!LAB_ENABLED) {
        const { data, error } = await db().rpc("street_view");
        if (error || !data?.me || !data?.state) throw new Error(`Could not check your ${appName()} profile`);
        const me = data.me as { household_id: string | null };
        const state = data.state as { households: { id: string; display_name: string; about?: string; people?: unknown[] }[]; lights: { household_id: string; retired?: boolean; status?: string }[] };
        const household = state.households.find((item) => item.id === me.household_id);
        const hasListing = state.lights.some((item) => item.household_id === me.household_id && !item.retired && item.status === "on");
        setLegacyName(!profile && hasListing ? household?.display_name ?? "" : "");
        setLegacyAbout(!profile && hasListing ? household?.about?.slice(0, 180) ?? "" : "");
        setLegacyPeople(!profile && hasListing ? household?.people?.length ?? 0 : 0);
        setHasCherishlyListing(state.lights.some((item) => item.household_id === me.household_id && !item.retired));
        const { data: ownLink, error: ownLinkError } = await db().rpc("my_odp_link");
        if (ownLinkError) throw ownLinkError;
        setLinked(ownLink?.did === connection.did && ownLink?.household_id === me.household_id);
      }
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not connect the AT account"));
  }, [reload]);

  const act = async (run: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await run(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The account request failed"); }
    finally { setBusy(false); }
  };

  return <main id="main" className="pl-page"><section className="pl-section">
    <h1>Your profile home</h1>
    <p>Your dating profile is yours. {appName()} prepares its portable account when you create a profile.</p>
    {signedIn === false && <p><a className="pl-btn pl-btn-primary" href="/signin?next=%2Fopen-dating">Sign in to {appName()}</a></p>}
    {signedIn === null && <p>Checking your {appName()} sign-in…</p>}
    {signedIn === true && hostAvailable === null && <p>Checking profile management&hellip;</p>}
    {signedIn === true && hostAvailable === true && <>
    {error && <p role="alert" className="pl-banner">{error}</p>}
    {connected ? <>
      <p>Connected: <code>{connected}</code></p>
      {profileExists ? <>
        <p>{linked ? `Your Space profile is connected to ${appName()}.` : `Your AT profile is available. Link it to use ${appName()}.`}</p>
        {linked && listingOff && <button className="pl-btn pl-btn-primary" disabled={busy} onClick={() => void act(async () => {
          const connection = await restoreSpace();
          if (!connection || connection.did !== connected) throw new Error("The connected AT account changed");
          requireOwnerSpace(connection);
          const entry = await connection.space.getListingEntry(connected);
          if (!entry || !validTiming(entry.value["timing"]))
            throw new Error("This listing needs a valid availability setting before it can be shown again");
          await connection.space.putRawRecord(connected, "com.opendatingprotocol.listing", { ...entry.value, status: "on" }, entry.rkey);
          if (!(await refreshPortableProjection(connection)).active)
            throw new Error(`Your AT listing is on, but ${appName()} has not refreshed its matching view yet. Try again shortly.`);
          setListingOff(false); await reload();
        })}>Show my listing in {appName()} again</button>}
        {needsKeys && <>
          <p>Before {appName()} can safely edit this profile, give each person a stable identity key. Please check the people in your AT profile: {spacePeople.join(", ")}.</p>
          <button className="pl-btn" disabled={busy} onClick={() => {
            if (!window.confirm(`Add stable identity keys to these AT profile members: ${spacePeople.join(", ")}? Their other profile details stay as they are.`)) return;
            void act(async () => {
              const connection = await restoreSpace();
              if (!connection || connection.did !== connected) throw new Error("The connected AT account changed");
              requireOwnerSpace(connection);
              const latest = await connection.space.getProfile(connected);
              if (!latest || !Array.isArray(latest["people"])) throw new Error("The AT profile changed. Reload and review it again.");
              const used = new Set<string>();
              const people = (latest["people"] as Record<string, unknown>[]).map((person) => {
                let key = typeof person["memberKey"] === "string" ? person["memberKey"] : "";
                if (!key || used.has(key)) key = `c-${crypto.randomUUID().replaceAll("-", "")}`;
                used.add(key);
                return { ...person, memberKey: key };
              });
              await connection.space.putRawRecord(connected, "com.opendatingprotocol.profile", { ...latest, people });
              setSpaceMembers(people.map((person) => ({ name: String((person as Record<string, unknown>)["name"] ?? "Unnamed member"), key: String(person.memberKey) })));
              setNeedsKeys(false);
            });
          }}>Prepare this profile</button>
        </>}
        {!linked && !needsKeys && <>
          <label htmlFor="odp-owner-member">Which person in this AT profile is you?</label>
          <select id="odp-owner-member" value={selectedMemberKey} onChange={(event) => setSelectedMemberKey(event.target.value)}>
            <option value="">Choose yourself</option>
            {spaceMembers.map((member, index) => <option key={member.key} value={member.key}>{member.name} ({index + 1})</option>)}
          </select>
          <p className="pl-fine">This connects your {appName()} likes and chats to the right person. Check carefully if names are similar.</p>
          {hasCherishlyListing ? <button className="pl-btn pl-btn-primary" disabled={busy || !selectedMemberKey} onClick={() => void act(async () => {
          const connection = await restoreSpace();
          if (!connection || connection.did !== connected) throw new Error("The connected AT account changed");
          await ensureCherishlyListing(connection);
          await bindPortableProfile(selectedMemberKey); setLinked(true); await reload();
        })}>Link to {appName()}</button> : <button className="pl-btn pl-btn-primary" disabled={busy || !selectedMemberKey} onClick={() => {
          sessionStorage.setItem(`odp_import_owner:${connected}`, selectedMemberKey);
          window.location.assign("/profile/new");
        }}>Create a {appName()} listing</button>}
        {!hasCherishlyListing && <p className="pl-fine">Your AT profile stays as it is. {appName()} will ask how you want to meet and create its own listing.</p>}
        </>}
        <Link className="pl-btn pl-btn-primary" to="/profile">Edit your profile</Link>
        <button className="pl-btn pl-btn-danger" disabled={busy} onClick={() => {
          if (!window.confirm(`Remove your dating profile from its AT Space? ${appName()} and other clients will stop serving the source record, but copies already saved elsewhere may remain.`)) return;
          void act(async () => {
            await deletePortableProfile();
            const connection = await restoreSpace();
            if (!connection || connection.did !== connected || await connection.space.getProfile(connection.did))
              throw new Error("The profile deletion could not be verified. Please retry before leaving the Space.");
            if ((await refreshPortableProjection(connection)).active)
              throw new Error(`The AT profile was removed, but ${appName()} has not cleared its matching view yet. Try again shortly.`);
            setProfileExists(false); setLinked(false); await reload(); notify("Your AT profile was removed at its source.");
          });
        }}>Remove my AT profile</button>
      </> : <>
        {legacyName ? <>
          <p>Move your existing {appName()} profile, <strong>{legacyName}</strong>, with any picture and its listing to AT account <code>{connected}</code>. Your likes and chats stay in {appName()}.</p>
          <p className="pl-fine">Profile preview: {legacyPeople} {legacyPeople === 1 ? "person" : "people"}{legacyAbout ? `; ${legacyAbout}` : ""}</p>
          <button className="pl-btn" disabled={busy} onClick={() => {
            if (!window.confirm(`Move ${legacyName} to AT account ${connected}? Check that this is your own AT account before continuing.`)) return;
            void act(async () => {
              const connection = await restoreSpace();
              if (!connection || connection.did !== connected) throw new Error("The connected AT account changed");
              const movedPicture = await migrateExistingProfile(connection);
              if (!await connection.space.getProfile(connection.did) || !await connection.space.getListing(connection.did))
                throw new Error("The moved profile could not be read back from your AT account");
              await bindPortableProfile();
              if (movedPicture) await removeMovedLegacyPicture(movedPicture);
              setProfileExists(true); setLinked(true); setLegacyName(""); await reload();
            });
          }}>Move my profile</button>
        </> : <>
          <p>Create your {appName()} profile to save it in your AT account.</p>
          <Link className="pl-btn" to="/profile/new">Create profile</Link>
        </>}
      </>}
    </> : <>
      <p>Your profile could not be prepared right now. Try again in a moment.</p>
    </>}
    </>}
  </section></main>;
}
