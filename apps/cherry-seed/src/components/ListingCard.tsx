import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ProfileBadgeSlots } from "@/extensions/slots";
import { PersonTagGroups, TagMatchSummary } from "@/components/ProfileTags";
import { MADE_UP_NOTICE, doorLabel, isLive } from "@/protocol/rules";
import { plainText } from "@/lib/plain";
import type { Household, Listing, Person } from "@/protocol/types";
import {
  PICTURE_KIND_LABEL,
  ago,
  cardHeading,
  displayName,
  meetText,
  openToText,
  profileCopy,
  whenText,
  whereLine,
} from "@/lib/format";
import { MASSAGE_TANTRA_NOTE, genderText } from "@/protocol/matching";
import type { TagMatch } from "@/protocol/tags";

function initials(h: Household): string {
  return h.people
    .slice(0, 3)
    .map((p) => p.name.trim().charAt(0).toUpperCase())
    .join("");
}

// A real profile has no picture yet: a lit window with their initials stands in, the same size
// as a portrait so the layout never jumps. A picture that cannot be loaded falls back to the same
// window: the profile's own account is the only source, so a source that is unreachable right now
// means there is nothing to show, and a blank is the honest answer.
export function Portrait({
  h,
  className = "",
  eager = false,
}: {
  h: Household;
  className?: string;
  eager?: boolean;
}) {
  // The address that failed, not a flag: a profile read again with a new picture tries again.
  const [unreachable, setUnreachable] = useState("");
  if (!h.picture || h.picture === unreachable) {
    return (
      <div
        className={`pl-portrait pl-portrait-blank ${className}`}
        role="img"
        aria-label={`${displayName(h)}, no picture`}
      >
        <span aria-hidden="true">{initials(h)}</span>
      </div>
    );
  }
  return (
    <img
      src={h.picture}
      width={800}
      height={800}
      alt={`${displayName(h)}, ${PICTURE_KIND_LABEL[h.picture_kind].toLowerCase()} picture${h.example ? " (fictional)" : ""}`}
      className={`pl-portrait ${className}`}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onError={() => setUnreachable(h.picture)}
    />
  );
}

export function PeopleLine({ h }: { h: Household }) {
  return (
    <p className="pl-people">
      {h.people.map((p, i) => (
        <span key={p.id}>
          {i > 0 ? ", " : ""}
          {p.name} {p.age ? p.age : null}
          <span className="pl-pron"> ({p.pronouns ?? genderText(p)})</span>
        </span>
      ))}
    </p>
  );
}

export function ListingFacts({ listing }: { listing: Listing }) {
  return (
    <dl className="pl-facts">
      <div>
        <dt>Would like to meet</dt>
        <dd>{meetText(listing)}</dd>
      </div>
      <div>
        <dt>Open to</dt>
        <dd>
          {openToText(listing.open_to)}
          {listing.open_to.includes("massage_tantra") ? (
            <small className="block">{MASSAGE_TANTRA_NOTE}</small>
          ) : null}
        </dd>
      </div>
      <div>
        <dt>Where</dt>
        <dd>{whereLine(listing)}</dd>
      </div>
      <div>
        <dt>When</dt>
        <dd>{whenText(listing.when)}</dd>
      </div>
    </dl>
  );
}

export function Boundaries({ list }: { list: string[] }) {
  if (list.length === 0) return null;
  return (
    <p className="pl-bounds">
      <span>Boundaries:</span> {list.join(", ")}
    </p>
  );
}

// Only the doors worth knowing about get a label: a person doing it themselves is the normal case.
function doorNote(listing: Listing, mine: boolean): string | null {
  return listing.posted_via === "assistant" ? doorLabel(listing.posted_via, mine, "listing") : null;
}

export function ListingCard({
  listing,
  household,
  now,
  preview = false,
  still = false,
  why,
  tagMatches,
}: {
  listing: Listing;
  household: Household;
  now: Date;
  preview?: boolean;
  /** shown as a picture of the app (the front page): no caption, footer, button or preview mark */
  still?: boolean;
  why?: string | undefined;
  tagMatches?: readonly TagMatch[];
}) {
  const note = doorNote(listing, preview);
  // The profile's own older note if it has one, else what the account says about its people
  const about = profileCopy(household, household.about?.trim() ?? "");
  const copy = profileCopy(household, listing.note || about);
  const cardText = copy.length > 240 ? `${copy.slice(0, 237).trimEnd()}...` : copy;
  // A made-up profile is never "available now": nobody is active there.
  const shown: Listing = household.example ? { ...listing, when: { kind: "open" } } : listing;
  const onNow = !household.example && listing.when.kind === "now" && isLive(listing, now);
  return (
    <article className="pl-lightcard">
      <div className="pl-card-top">
        <figure className="pl-card-photo">
          <Portrait h={household} />
          {household.picture && !still ? (
            <figcaption>{PICTURE_KIND_LABEL[household.picture_kind].toLowerCase()}</figcaption>
          ) : null}
        </figure>
        <div className="pl-card-head">
          <h3>{cardHeading(household)}</h3>
          {household.kind !== "single" ? <PeopleLine h={household} /> : null}
          {household.example || !household.verified || note || onNow ? (
            <p className="pl-tags">
              {household.example ? (
                <span className="pl-tag pl-tag-example">Fictional sample</span>
              ) : null}
              {!household.example && !household.verified ? (
                <span className="pl-tag">Not verified</span>
              ) : null}
              {note ? <span className="pl-tag">{note}</span> : null}
              {onNow ? <span className="pl-onnow">On now</span> : null}
            </p>
          ) : null}
          <ProfileBadgeSlots household={household} />
        </div>
      </div>
      {tagMatches?.length ? <TagMatchSummary matches={tagMatches} /> : null}
      {cardText ? <p className="pl-note">{cardText}</p> : null}
      <ListingFacts listing={shown} />
      <Boundaries list={listing.boundaries} />
      {why ? <p className="pl-why">{plainText(why)}</p> : null}
      {still ? null : (
        <footer>
          {household.example ? (
            <span className="pl-meta">{MADE_UP_NOTICE}</span>
          ) : !household.odp_imported ? (
            <span className="pl-meta">Active {ago(household.last_active, now)}</span>
          ) : null}
          {preview ? (
            <span className="pl-meta">Preview</span>
          ) : (
            <Link
              to="/browse/$profileId"
              params={{ profileId: listing.id }}
              className="pl-btn pl-btn-like pl-btn-sm"
              aria-label={`View ${displayName(household)}'s profile`}
            >
              View profile
            </Link>
          )}
        </footer>
      )}
    </article>
  );
}

export function PersonFacts({
  p,
  highlighted,
}: {
  p: Person;
  highlighted?: ReadonlySet<string> | undefined;
}) {
  return (
    <li>
      <h3>
        {p.name}
        {p.age ? `, ${p.age}` : null}
        <span className="pl-pron"> ({p.pronouns ?? genderText(p)})</span>
      </h3>
      <dl className="pl-facts">
        <div>
          <dt>Is</dt>
          <dd>{genderText(p)}</dd>
        </div>
        {p.orientation ? (
          <div>
            <dt>Orientation</dt>
            <dd>{p.orientation}</dd>
          </div>
        ) : null}
        {p.boundaries.length ? (
          <div>
            <dt>Boundaries</dt>
            <dd>{p.boundaries.join(", ")}</dd>
          </div>
        ) : null}
        <PersonTagGroups person={p} highlighted={highlighted} />
      </dl>
    </li>
  );
}
