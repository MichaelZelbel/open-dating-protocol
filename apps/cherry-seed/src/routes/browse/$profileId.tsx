import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Boundaries, ListingFacts, PersonFacts, Portrait } from "@/components/ListingCard";
import { WaitingNotice } from "@/components/ReadingNotice";
import { HeldNotice } from "@/components/HeldNotice";
import { ProfileTagMatches } from "@/components/ProfileTags";
import { SafetyActions } from "@/components/SafetyActions";
import { SampleMedia } from "@/components/SampleMedia";
import { SpaceMedia } from "@/components/SpaceMedia";
import { OwnerSpaceMedia } from "@/components/OwnerSpaceMedia";
import { PICTURE_NOTE, displayName, householdSummary, profileCopy } from "@/lib/format";
import { fitsViewer, likeKinds } from "@/protocol/matching";
import { plainText } from "@/lib/plain";
import { NoProfile, ProfileBadgeSlots } from "@/extensions/slots";
import { declinedBefore, householdOfPerson, likesLeftToday, liveListingsOf } from "@/protocol/ops";
import {
  DECLINED_BEFORE_REFUSAL,
  MADE_UP_NOTICE,
  REASON_MAX,
  REASON_MIN,
  dailyLimitRefusal,
  doorLabel,
  isLive,
} from "@/protocol/rules";
import { inCommon } from "@/protocol/tags";
import type { LikeKind } from "@/protocol/types";
import { useDemo } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/browse/$profileId")({
  head: () => ({
    meta: [
      { title: `A profile in Browse | ${appName()}` },
      {
        name: "description",
        content:
          "Read the profile, meet the people behind it, and send a like with a first message.",
      },
    ],
  }),
  component: ListingPage,
});

function ListingPage() {
  const { profileId } = Route.useParams();
  const { state, now, me, ready, run, notify } = useDemo();
  const navigate = useNavigate();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [kind, setKind] = useState<LikeKind | "">("");
  const [sending, setSending] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  if (!state || !ready) {
    return (
      <main id="main" className="pl-page">
        <StillLoading>Opening the profile&hellip;</StillLoading>
      </main>
    );
  }
  const listing = state.listings.find((l) => l.id === profileId);
  const owner = listing ? state.households.find((h) => h.id === listing.household_id) : undefined;
  if (!listing || !owner) {
    return (
      <main id="main" className="pl-page">
        <div className="pl-empty">
          <h1>That profile is not in Browse.</h1>
          <p>
            It may have been switched off
            {me ? "" : ", or it belongs to real people you see once you are signed in"}.
          </p>
          <div className="pl-row">
            <Link to="/browse" className="pl-btn pl-btn-ink">
              Back to Browse
            </Link>
            {!me ? (
              <Link
                to="/signin"
                search={{ next: `/browse/${profileId}` }}
                className="pl-btn pl-btn-ghost"
              >
                Sign in
              </Link>
            ) : null}
          </div>
        </div>
      </main>
    );
  }
  const mineH = me ? householdOfPerson(state, me.person_id) : null;
  const mine = mineH?.id === owner.id;
  // A fictional sample, or a scripted example that is not the viewer's own: nobody is behind it, so
  // no like form and no report.
  const madeUp = !mine && Boolean(owner.sample || owner.example);
  const tagMatches = mineH && !mine ? inCommon(mineH.people, owner.people) : [];
  const highlightedTags = new Map<string, Set<string>>();
  for (const { theirs } of tagMatches) {
    const tags = highlightedTags.get(theirs.person_id) ?? new Set<string>();
    tags.add(theirs.tag);
    highlightedTags.set(theirs.person_id, tags);
  }
  const live = isLive(listing, now);
  const fit =
    mineH && !mine
      ? fitsViewer(listing, owner, mineH, liveListingsOf(state, mineH, now), state.choices?.open_to)
      : null;
  const kinds =
    mineH && !mine
      ? likeKinds(listing, owner, mineH, liveListingsOf(state, mineH, now), state.choices?.open_to)
      : [];
  // one fitting kind is the answer; with two, the person chooses
  const chosen = kinds.length === 1 ? kinds[0] : kind;
  const counted = me ? likesLeftToday(state, me.person_id, now) : { left: 0, per_day: 10 };
  const { per_day } = counted;
  // the like on its way is counted already, and it is the one this form is about
  const left = counted.left + (sending ? 1 : 0);
  const len = reason.trim().length;
  const existing = mineH
    ? state.likes.find(
        (k) =>
          k.listing_id === listing.id &&
          k.from_household_id === mineH.id &&
          (k.status === "waiting" || k.status === "matched"),
      )
    : undefined;
  const saidNo = mineH && !mine ? declinedBefore(state.likes, mineH.id, owner.id) : false;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setError("");
    if (!chosen) return setError("Choose whether this like means a date or friends.");
    const r = run({ type: "sendLike", listing_id: listing.id, reason, kind: chosen });
    if (!r.ok) return setError(r.error);
    // The page stays, with the words in it, until the server has the like. When it does not, the
    // notice says why and the form is still there to send again.
    setSending(true);
    const answer = await r.answer;
    if (!answer.ok) return setSending(false);
    notify(`You sent ${owner.display_name} a ${chosen} like with your message.`);
    if (here.current) void navigate({ to: "/likes", search: { tab: "outgoing" } });
  };

  return (
    <main id="main" className="pl-page pl-detail">
      <p className="pl-back">
        <Link to="/browse">Back to Browse</Link>
      </p>
      <div className="pl-detail-grid">
        <section className="pl-detail-main" aria-labelledby="lh">
          <div className="pl-detail-hero">
            <Portrait h={owner} eager />
            <div>
              <h1 id="lh">{displayName(owner)}</h1>
              <p className="pl-meta">{householdSummary(owner)}</p>
              {owner.example || (!owner.example && listing.when.kind === "now" && live) ? (
                <p className="pl-tags">
                  {owner.example ? (
                    <span className="pl-tag pl-tag-example">Fictional sample</span>
                  ) : null}
                  {!owner.example && listing.when.kind === "now" && live ? (
                    <span className="pl-onnow">On now</span>
                  ) : null}
                </p>
              ) : null}
              {owner.example ? <p className="pl-meta">{MADE_UP_NOTICE}</p> : null}
              <ProfileBadgeSlots household={owner} />
              {listing.note ? (
                <p className="pl-note pl-note-lg">{profileCopy(owner, listing.note)}</p>
              ) : null}
              {listing.posted_via === "assistant" ? (
                <p className="pl-door-label">{doorLabel(listing.posted_via, mine, "listing")}</p>
              ) : null}
            </div>
          </div>
          {me && mineH && tagMatches.length ? (
            <ProfileTagMatches
              matches={tagMatches}
              personId={me.person_id}
              grouped={mineH.kind !== "single" || owner.kind !== "single"}
            />
          ) : null}
          <ListingFacts
            listing={owner.example ? { ...listing, when: { kind: "open" } } : listing}
          />
          <Boundaries list={listing.boundaries} />
          {owner.about ? <p className="pl-about">{profileCopy(owner, owner.about)}</p> : null}
          {PICTURE_NOTE[owner.picture_kind] ? (
            <p className="pl-fine">{PICTURE_NOTE[owner.picture_kind]}</p>
          ) : null}
          {owner.odp_owner_space ? (
            <OwnerSpaceMedia householdId={owner.id} mainShown={Boolean(owner.picture)} />
          ) : owner.odp_did ? (
            // Read straight from the shared Space, so never through the picture check: only the
            // profile's own people see this gallery.
            mine ? (
              <SpaceMedia did={owner.odp_did} mainShown={Boolean(owner.picture)} />
            ) : null
          ) : owner.sample_media ? (
            <SampleMedia media={owner.sample_media} mainPicture={owner.picture} />
          ) : owner.sample ? (
            <section className="pl-section" aria-label="Profile media">
              <h2>Gallery</h2>
              <p className="pl-fine">
                This gallery could not be loaded right now. Try again later.
              </p>
            </section>
          ) : null}

          <h2>{owner.kind === "single" ? "The person" : "The people"}</h2>
          <ul className="pl-people-list">
            {owner.people.map((p) => (
              <PersonFacts key={p.id} p={p} highlighted={highlightedTags.get(p.id)} />
            ))}
          </ul>
          {mineH && !mine && !madeUp ? (
            <SafetyActions householdId={owner.id} name={owner.display_name} />
          ) : null}
        </section>

        <aside className="pl-likebox" aria-labelledby="kh">
          <h2 id="kh">
            {owner.odp_imported
              ? "Shared profile"
              : madeUp
                ? "To meet real people"
                : "Send a like with a message"}
          </h2>
          {owner.odp_imported ? (
            <>
              <p>
                {owner.example
                  ? "This sample shows how a profile can appear in more than one app."
                  : "You can view this profile here. Likes and messages stay in the app the person uses."}
              </p>
              <Link to="/browse" className="pl-btn pl-btn-ghost pl-btn-block">
                Back to Browse
              </Link>
            </>
          ) : madeUp ? (
            <>
              <p>There is nobody behind this sample, so it cannot receive likes or messages.</p>
              {!me || !mineH ? (
                <NoProfile where="sample-meet" next={`/browse/${listing.id}`}>
                  {!me ? (
                    <Link
                      to="/signin"
                      search={{ next: `/browse/${listing.id}` }}
                      className="pl-btn pl-btn-ink pl-btn-block"
                    >
                      Sign in to meet real people
                    </Link>
                  ) : (
                    <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-block">
                      Create your profile
                    </Link>
                  )}
                </NoProfile>
              ) : (
                <Link to="/browse" className="pl-btn pl-btn-ghost pl-btn-block">
                  Back to Browse
                </Link>
              )}
            </>
          ) : !ready ? (
            <div className="pl-loading" aria-busy="true" />
          ) : !me ? (
            <>
              <p>A like needs your own sign-in, so the other side knows a real person liked.</p>
              <Link
                to="/signin"
                search={{ next: `/browse/${listing.id}` }}
                className="pl-btn pl-btn-ink pl-btn-block"
              >
                Sign in to like
              </Link>
            </>
          ) : !mineH ? (
            <>
              <p>Create your own profile first: say who you are and who you would like to meet.</p>
              <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-block">
                Create your profile
              </Link>
            </>
          ) : mine ? (
            me?.held ? (
              <HeldNotice held={me.held} />
            ) : me?.checking || me?.reading ? (
              <WaitingNotice me={me} />
            ) : (
              <p>This is your own profile. People can like it in Browse.</p>
            )
          ) : me?.held ? (
            <p>
              Your profile is hidden while we look at it, so you cannot send likes right now. The
              notice on My profile says more.
            </p>
          ) : !live ? (
            <p>This profile is not on right now, so nobody can like it.</p>
          ) : existing && !sending ? (
            <>
              <p>Your profile already liked this one. The answers show up under Likes.</p>
              <Link to="/likes" search={{ tab: "outgoing" }} className="pl-btn pl-btn-ghost">
                See your likes
              </Link>
            </>
          ) : saidNo && !sending ? (
            <p>{DECLINED_BEFORE_REFUSAL}</p>
          ) : liveListingsOf(state, mineH, now).length === 0 ? (
            <>
              <p>
                A like shows your profile to the other side, so your own profile needs to be visible
                in Browse first.
              </p>
              <Link to="/profile" className="pl-btn pl-btn-ghost pl-btn-block">
                Open My profile
              </Link>
            </>
          ) : fit && !fit.fits ? (
            <p>This profile does not fit you: {plainText(fit.reason)}</p>
          ) : (
            <form onSubmit={(e) => void submit(e)} noValidate aria-busy={sending}>
              <fieldset className="pl-fieldset" disabled={sending}>
                <legend>What does this like mean?</legend>
                {kinds.map((k) => (
                  <label key={k} className="pl-radio">
                    <input
                      type="radio"
                      name="kind"
                      value={k}
                      checked={chosen === k}
                      onChange={() => setKind(k)}
                    />
                    {k === "date"
                      ? "A date: you would like to date them"
                      : "Friends: you would like to get to know them as a friend"}
                  </label>
                ))}
              </fieldset>
              <label htmlFor="reason">Your first message</label>
              <p id="reason-help" className="pl-fine">
                {owner.display_name} sees your message with your like. If they like you back, it is
                the first message in your chat.
              </p>
              <textarea
                id="reason"
                name="reason"
                rows={5}
                value={reason}
                readOnly={sending}
                onChange={(e) => setReason(e.target.value)}
                aria-describedby="reason-help reason-count reason-error"
                maxLength={REASON_MAX + 40}
                placeholder="What caught your eye, and what would you like to do together?"
              />
              <p
                id="reason-count"
                className={`pl-count-chars ${len > REASON_MAX ? "is-over" : ""}`}
              >
                {len} of {REASON_MAX} characters{len < REASON_MIN ? `, at least ${REASON_MIN}` : ""}
              </p>
              {/* used up, the form says what the request and the assistant would answer */}
              <p className="pl-likes-left">
                {left > 0
                  ? `You have ${left} of ${per_day} likes available now. Each sent like counts against this limit for 24 hours.`
                  : dailyLimitRefusal(per_day)}
              </p>
              <p id="reason-error" className="pl-error" role="alert">
                {error}
              </p>
              <button
                type="submit"
                className="pl-btn pl-btn-ink pl-btn-block"
                disabled={left <= 0 || sending}
              >
                {sending ? "Sending\u2026" : "Send like and message"}
              </button>
            </form>
          )}
        </aside>
      </div>
    </main>
  );
}
