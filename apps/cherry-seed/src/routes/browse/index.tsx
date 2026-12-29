import { appName } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { CouldNotReach, TryAgain } from "@/components/CouldNotReach";
import { CreateProfileLink } from "@/components/CreateProfileLink";
import { ListingCard } from "@/components/ListingCard";
import { sampleMediaRead, splitBrowse } from "@/lib/browse";
import { householdOfPerson, liveListingsOf } from "@/protocol/ops";
import { inCommon } from "@/protocol/tags";
import type { Household, Place } from "@/protocol/types";
import { WaitingNotice } from "@/components/ReadingNotice";
import { HeldNotice } from "@/components/HeldNotice";
import { browseIntro } from "@/extensions/registry";
import { NoProfile } from "@/extensions/slots";
import { useDemo } from "@/state/demo";

export const Route = createFileRoute("/browse/")({
  head: () => ({
    meta: [
      { title: `Browse profiles | ${appName()}` },
      {
        name: "description",
        content: `Browse compatible real profiles and fictional samples that show how ${appName()} works.`,
      },
    ],
  }),
  component: Browse,
});

const KINDS: { id: Household["kind"]; label: string }[] = [
  { id: "single", label: "Singles" },
  { id: "couple", label: "Couples" },
  { id: "group", label: "Groups" },
];

const WHERE: { id: string; label: string; places: Place[] }[] = [
  { id: "in_person", label: "In person", places: ["in_person"] },
  {
    id: "vr",
    label: "VR",
    places: ["vrchat", "resonite", "chilloutvr", "second_life", "other_vr"],
  },
  { id: "games", label: "Games and calls", places: ["game", "call"] },
];

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" className="pl-chip" aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

// The board could not be loaded at all: an end to the wait and a way to try again, instead of
// "Opening Browse" for good. The banner above says what failed.
function BrowseDidNotLoad({ reload }: { reload: () => Promise<unknown> }) {
  return (
    <main id="main" className="pl-page">
      <CouldNotReach title="Browse did not load." retry={reload} />
    </main>
  );
}

function Browse() {
  const { state, now, me, ready, error, reload } = useDemo();
  const [kinds, setKinds] = useState<Household["kind"][]>([]);
  const [where, setWhere] = useState<string[]>([]);

  const viewer = state && me ? householdOfPerson(state, me.person_id) : null;
  const Intro = browseIntro();
  const held = Boolean(me?.held);
  const hasListing = Boolean(!held && state && viewer && liveListingsOf(state, viewer, now).length);

  // Two boards that never mix: real people, matched both ways as always, and the fictional
  // samples, which the server's allowlist names and which every visitor may read.
  const { realItems, sampleItems } = useMemo(() => {
    if (!state) return { realItems: [], sampleItems: [] };
    const places = WHERE.filter((w) => where.includes(w.id)).flatMap((w) => w.places);
    const { real, samples } = splitBrowse(state, now, me?.person_id ?? null, {
      kinds,
      where: places,
    });
    // A held profile's owner has an empty Browse of real people until it is published again.
    return { realItems: me?.held ? [] : real, sampleItems: samples };
  }, [state, now, me, kinds, where]);

  const anyFilter = kinds.length + where.length > 0;
  // An app that was set up without samples has none to speak of; a filter that hides them does not
  // count as none.
  const haveSamples = Boolean(state?.households.some((h) => h.sample));
  // The original sample illustrations are bundled with the app. If a sample arrives without its
  // illustration or intentional empty gallery, say so rather than implying its picture loaded.
  const mediaRead = sampleMediaRead(sampleItems);

  if (!state && error) return <BrowseDidNotLoad reload={reload} />;
  if (!state || !ready) {
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Opening Browse&hellip;</p>
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="pl-page">
      <header className="pl-pagehead">
        <h1>Browse profiles</h1>
        {Intro && !viewer ? (
          <Intro signedIn={Boolean(me)} />
        ) : (
          <>
            <p>
              {!me
                ? `${haveSamples ? "You are viewing fictional samples. " : ""}Sign in and create your profile to see compatible real people.`
                : !viewer
                  ? `Create your profile to see compatible real people.${haveSamples ? " You can explore the fictional samples below meanwhile." : ""}`
                  : hasListing
                    ? "The real profiles here fit yours both ways. Send a like with a first message when you want to meet someone."
                    : `The real profiles here welcome a profile like yours.${haveSamples ? " The fictional samples below are for reading only." : ""}`}
            </p>
            {/* a phone shows no menu bar to a visitor: the way to a profile is here */}
            {!me ? (
              <p className="pl-row">
                <CreateProfileLink className="pl-btn pl-btn-primary" />
                <Link to="/signin" search={{ next: "/browse" }} className="pl-btn pl-btn-ink">
                  Sign in
                </Link>
              </p>
            ) : null}
          </>
        )}
      </header>

      {held ? <HeldNotice held={me?.held} /> : null}
      <WaitingNotice me={me} />

      <div className="pl-filters" role="group" aria-label="Filter Browse">
        <div className="pl-filter">
          <span id="f-who" className="pl-filter-label">
            Who
          </span>
          <div className="pl-chips" role="group" aria-labelledby="f-who">
            {KINDS.map((k) => (
              <Chip
                key={k.id}
                on={kinds.includes(k.id)}
                onClick={() => setKinds((l) => toggle(l, k.id))}
              >
                {k.label}
              </Chip>
            ))}
          </div>
        </div>
        <div className="pl-filter">
          <span id="f-where" className="pl-filter-label">
            Where
          </span>
          <div className="pl-chips" role="group" aria-labelledby="f-where">
            {WHERE.map((w) => (
              <Chip
                key={w.id}
                on={where.includes(w.id)}
                onClick={() => setWhere((l) => toggle(l, w.id))}
              >
                {w.label}
              </Chip>
            ))}
          </div>
        </div>
        {anyFilter ? (
          <button
            type="button"
            className="pl-linkbtn"
            onClick={() => {
              setKinds([]);
              setWhere([]);
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {me ? (
        <section aria-labelledby="real-h">
          <h2 id="real-h">Real people</h2>
          {realItems.length ? (
            <>
              <p className="pl-count-line" aria-live="polite">
                {realItems.length} {realItems.length === 1 ? "profile" : "profiles"}{" "}
                {hasListing ? "fit yours" : "welcome yours"}
              </p>
              <div className="pl-board">
                {realItems.map(({ listing, household, why }) => (
                  <ListingCard
                    key={listing.id}
                    listing={listing}
                    household={household}
                    now={now}
                    why={hasListing ? why : undefined}
                    {...(viewer ? { tagMatches: inCommon(viewer.people, household.people) } : {})}
                  />
                ))}
              </div>
            </>
          ) : (
            <NoProfile where="browse-empty" hasProfile={Boolean(viewer)}>
              <div className="pl-empty">
                <p>
                  {anyFilter
                    ? "No real profile matches those filters."
                    : held
                      ? "Real profiles show here again when your profile is published."
                      : me.reading
                        ? "Real profiles show here as soon as your own profile does."
                        : viewer
                          ? "No real profile fits yours right now. Widen who you would like to meet or where, and let people come to you."
                          : "Create your own profile to see the real people whose profiles fit yours."}
                </p>
                <Link to={viewer ? "/profile" : "/profile/new"} className="pl-btn pl-btn-primary">
                  {viewer ? "See your profile" : "Create your profile"}
                </Link>
              </div>
            </NoProfile>
          )}
        </section>
      ) : null}

      <section aria-labelledby="sample-h" className={me ? "pl-browse-sample" : undefined}>
        <h2 id="sample-h">Fictional sample profiles</h2>
        {haveSamples ? (
          <p>These are made up for you to explore. They cannot receive likes or messages.</p>
        ) : null}
        {sampleItems.length ? (
          <>
            <p className="pl-count-line" aria-live="polite">
              {sampleItems.length} {sampleItems.length === 1 ? "sample" : "samples"}
            </p>
            {!mediaRead ? (
              <p className="pl-fine">Some pictures are unavailable right now.</p>
            ) : null}
            <div className="pl-board">
              {sampleItems.map(({ listing, household }) => (
                <ListingCard
                  key={listing.id}
                  listing={listing}
                  household={household}
                  now={now}
                  {...(viewer ? { tagMatches: inCommon(viewer.people, household.people) } : {})}
                />
              ))}
            </div>
          </>
        ) : !haveSamples && error ? (
          <div className="pl-empty">
            <p>The fictional samples could not be loaded.</p>
            <TryAgain small retry={reload} />
          </div>
        ) : (
          <p className="pl-empty">
            {haveSamples
              ? "No fictional sample matches those filters."
              : "There are no fictional samples here yet."}
          </p>
        )}
      </section>
    </main>
  );
}
