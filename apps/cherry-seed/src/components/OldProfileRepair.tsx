import { appName } from "@/config/settings";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { db } from "@/lib/cherishly/client";
import { LAB_ENABLED, requireOwnerSpace, restoreSpace } from "@/lib/open-dating/auth";
import { validTiming } from "@/lib/open-dating/bridge";
import { bindPortableProfile, deletePortableProfile, ensureCherishlyListing, migrateExistingProfile, refreshPortableProjection, removeMovedLegacyPicture } from "@/lib/open-dating/bridge";
import { AllowButton, allowSentence } from "@/components/OwnAccount";
import { memberMessage } from "@/lib/member-error";
import type { DatingAccount } from "@/lib/open-dating/own-account";
import { useDemo } from "@/state/demo";

/**
 * The one-off repair of an older, separately connected profile, part of the page /open-dating
 * (src/components/ConnectAccount.tsx says who sees it). Where a profile is kept, the backup choice and
 * both downloads live in account settings (src/components/ProfileHomeSettings.tsx).
 */
export function OldProfileRepair() {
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
  const [checked, setChecked] = useState(false);
  // the profile is linked to an account this browser was never allowed to open
  const [needsAllow, setNeedsAllow] = useState<DatingAccount | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    void (async () => {
      const connection = await restoreSpace();
      if (!connection) {
        // An older connected account opened on a new device: the link is there, the permission is not.
        if (!LAB_ENABLED) {
          const { data: held, error: heldError } = await db().rpc("my_odp_link");
          if (heldError) throw heldError;
          if (typeof held?.did === "string") setNeedsAllow({ did: held.did, state: "own" });
        }
        return;
      }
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
        const { data, error } = await db().rpc("browse_view");
        if (error || !data?.me || !data?.state) throw new Error(`Your ${appName()} profile could not be checked. Try again.`);
        const me = data.me as { household_id: string | null };
        const state = data.state as { households: { id: string; display_name: string; about?: string; people?: unknown[] }[]; listings: { household_id: string; retired?: boolean; status?: string }[] };
        const household = state.households.find((item) => item.id === me.household_id);
        const hasListing = state.listings.some((item) => item.household_id === me.household_id && !item.retired && item.status === "on");
        setLegacyName(!profile && hasListing ? household?.display_name ?? "" : "");
        setLegacyAbout(!profile && hasListing ? household?.about?.slice(0, 180) ?? "" : "");
        setLegacyPeople(!profile && hasListing ? household?.people?.length ?? 0 : 0);
        setHasCherishlyListing(state.listings.some((item) => item.household_id === me.household_id && !item.retired));
        const { data: ownLink, error: ownLinkError } = await db().rpc("my_odp_link");
        if (ownLinkError) throw ownLinkError;
        setLinked(ownLink?.did === connection.did && ownLink?.household_id === me.household_id);
      }
    })().catch((cause: unknown) => setError(memberMessage(cause, "Your dating account could not be checked. Try again.")))
      .finally(() => setChecked(true));
  }, [reload, again]);

  const act = async (run: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await run(); }
    catch (cause) { setError(memberMessage(cause, "That did not work. Try again.")); }
    finally { setBusy(false); }
  };

  return <section className="pl-section">
    <h2>Your profile home</h2>
    <p>Your dating profile is yours. {appName()} prepares a dating account of your own for it when you create a profile.</p>
    {!checked && !error ? <p>Checking your profile&hellip;</p> : <>
    {error && <p role="alert" className="pl-banner">{error}</p>}
    {connected ? <>
      <p>Your own dating account is connected.</p>
      {profileExists ? <>
        <p>{linked ? `Your profile in your own account is connected to ${appName()}.` : `Your profile in your own account is ready. Link it to use ${appName()}.`}</p>
        {linked && listingOff && <button className="pl-btn pl-btn-primary" disabled={busy} onClick={() => void act(async () => {
          const connection = await restoreSpace();
          if (!connection || connection.did !== connected) throw new Error("Your dating account changed. Reload this page and try again.");
          requireOwnerSpace(connection);
          const entry = await connection.space.getListingEntry(connected);
          if (!entry || !validTiming(entry.value["timing"]))
            throw new Error("This profile needs a valid time setting before it can be shown again.");
          await connection.space.putRawRecord(connected, "com.opendatingprotocol.listing", { ...entry.value, status: "on" }, entry.rkey);
          if (!(await refreshPortableProjection(connection)).active)
            throw new Error(`Your profile is on in your account, but ${appName()} has not caught up yet. Try again shortly.`);
          setListingOff(false); await reload();
        })}>Show my profile in {appName()} again</button>}
        {needsKeys && <>
          <p>Before {appName()} can safely change this profile, each person in it needs a mark of their own. Please check the people in your profile: {spacePeople.join(", ")}.</p>
          <button className="pl-btn" disabled={busy} onClick={() => {
            if (!window.confirm(`Give each of these people a mark of their own: ${spacePeople.join(", ")}? Their other details stay as they are.`)) return;
            void act(async () => {
              const connection = await restoreSpace();
              if (!connection || connection.did !== connected) throw new Error("Your dating account changed. Reload this page and try again.");
              requireOwnerSpace(connection);
              const latest = await connection.space.getProfile(connected);
              if (!latest || !Array.isArray(latest["people"])) throw new Error("Your profile changed. Reload this page and look at it again.");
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
          <label htmlFor="odp-owner-member">Which person in this profile is you?</label>
          <select id="odp-owner-member" value={selectedMemberKey} onChange={(event) => setSelectedMemberKey(event.target.value)}>
            <option value="">Choose yourself</option>
            {spaceMembers.map((member, index) => <option key={member.key} value={member.key}>{member.name} ({index + 1})</option>)}
          </select>
          <p className="pl-fine">This connects your {appName()} likes and chats to the right person. Check carefully if names are similar.</p>
          {hasCherishlyListing ? <button className="pl-btn pl-btn-primary" disabled={busy || !selectedMemberKey} onClick={() => void act(async () => {
          const connection = await restoreSpace();
          if (!connection || connection.did !== connected) throw new Error("Your dating account changed. Reload this page and try again.");
          await ensureCherishlyListing(connection);
          await bindPortableProfile(selectedMemberKey); setLinked(true); await reload();
        })}>Link to {appName()}</button> : <button className="pl-btn pl-btn-primary" disabled={busy || !selectedMemberKey} onClick={() => {
          sessionStorage.setItem(`odp_import_owner:${connected}`, selectedMemberKey);
          window.location.assign("/profile/new");
        }}>Create a {appName()} profile</button>}
        {!hasCherishlyListing && <p className="pl-fine">Your profile in your account stays as it is. {appName()} will ask how you want to meet, then make its own profile.</p>}
        </>}
        <Link className="pl-btn pl-btn-primary" to="/profile">Edit your profile</Link>
        <button className="pl-btn pl-btn-danger" disabled={busy} onClick={() => {
          if (!window.confirm(`Remove your dating profile from your own account? ${appName()} and other apps will stop showing it, but copies that were saved elsewhere may stay.`)) return;
          void act(async () => {
            await deletePortableProfile();
            const connection = await restoreSpace();
            if (!connection || connection.did !== connected || await connection.space.getProfile(connection.did))
              throw new Error("We could not check that your profile was removed. Try again before you leave this page.");
            if ((await refreshPortableProjection(connection)).active)
              throw new Error(`Your profile was removed, but ${appName()} has not cleared it from Browse yet. Try again shortly.`);
            setProfileExists(false); setLinked(false); await reload(); notify("Your profile was removed from your account.");
          });
        }}>Remove my profile from my account</button>
      </> : <>
        {legacyName ? <>
          <p>Move your existing {appName()} profile, <strong>{legacyName}</strong>, with its picture to your own dating account. Your likes stay in {appName()}. Your chats are copied into the account too.</p>
          <p className="pl-fine">Profile preview: {legacyPeople} {legacyPeople === 1 ? "person" : "people"}{legacyAbout ? `; ${legacyAbout}` : ""}</p>
          <button className="pl-btn" disabled={busy} onClick={() => {
            if (!window.confirm(`Move ${legacyName} to your own dating account? Check that this account is yours before you go on.`)) return;
            void act(async () => {
              const connection = await restoreSpace();
              if (!connection || connection.did !== connected) throw new Error("Your dating account changed. Reload this page and try again.");
              const movedPicture = await migrateExistingProfile(connection);
              if (!await connection.space.getProfile(connection.did) || !await connection.space.getListing(connection.did))
                throw new Error("The moved profile could not be read back from your account. Try again.");
              await bindPortableProfile();
              if (movedPicture) await removeMovedLegacyPicture(movedPicture);
              setProfileExists(true); setLinked(true); setLegacyName(""); await reload();
            });
          }}>Move my profile</button>
        </> : <>
          <p>Create your {appName()} profile to save it in your own dating account.</p>
          <Link className="pl-btn" to="/profile/new">Create profile</Link>
        </>}
      </>}
    </> : needsAllow ? <>
      <p>{allowSentence(needsAllow.state)}</p>
      <AllowButton account={needsAllow} />
    </> : <>
      <p>Your profile could not be prepared right now. Try again in a moment.</p>
      <button type="button" className="pl-btn pl-btn-primary" onClick={() => { setChecked(false); setError(""); setAgain((n) => n + 1); }}>Try again</button>
    </>}
    </>}
  </section>;
}
