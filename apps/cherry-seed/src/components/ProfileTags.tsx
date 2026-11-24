import { TAG_CATEGORIES, personTags, type TagMatch } from "@/protocol/tags";
import type { Person } from "@/protocol/types";

export function TagMatchSummary({ matches }: { matches: readonly TagMatch[] }) {
  const labels = [...new Map(matches.map(({ theirs }) => [theirs.tag, theirs.label])).values()];
  if (!labels.length) return null;
  const more = labels.length - 3;
  return (
    <p className="pl-tag-match-summary">
      <strong>{labels.length} in common</strong>
      <span>
        {labels.slice(0, 3).join(", ")}
        {more > 0 ? ` and ${more} more` : ""}
      </span>
    </p>
  );
}

export function ProfileTagMatches({
  matches,
  personId,
  grouped,
}: {
  matches: readonly TagMatch[];
  personId: string;
  grouped: boolean;
}) {
  if (!matches.length) return null;
  const pairs = new Map<string, TagMatch[]>();
  for (const match of matches) {
    const pair = `${match.mine.person_id} / ${match.theirs.person_id}`;
    const entries = pairs.get(pair);
    if (entries) entries.push(match);
    else pairs.set(pair, [match]);
  }
  return (
    <section className="pl-tag-matches" aria-labelledby="tags-in-common">
      <h2 id="tags-in-common">In common</h2>
      {Array.from(pairs, ([pair, entries]) => {
        const { mine, theirs } = entries[0]!;
        return (
          <div className="pl-interest-choices" key={pair}>
            {grouped ? (
              <p className="pl-meta">
                {mine.person_id === personId ? "You" : mine.name} and {theirs.name}
              </p>
            ) : null}
            <ul className="pl-chips-static pl-tag-match-chips">
              {entries.map((match) => (
                <li key={`${match.mine.tag} / ${match.theirs.tag}`}>
                  {match.kind === "same" ? (
                    match.theirs.label
                  ) : (
                    <>
                      <span>{match.mine.label}</span>
                      <span className="pl-tag-match-with">with</span>
                      <span>{match.theirs.label}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

export function PersonTagGroups({
  person,
  highlighted,
}: {
  person: Person;
  highlighted?: ReadonlySet<string> | undefined;
}) {
  const grouped = new Map<string, { id: string; label: string }[]>();
  for (const tag of personTags(person)) {
    if (highlighted?.has(tag.id)) continue;
    const category = TAG_CATEGORIES.find(({ id }) => id === tag.category);
    const title = category
      ? category.intimate
        ? "Intimate"
        : category.label
      : "In their own words";
    const items = grouped.get(title);
    if (items) items.push(tag);
    else grouped.set(title, [tag]);
  }
  return Array.from(grouped, ([title, items]) => (
    <div className="pl-person-tags" key={title}>
      <dt>{title}</dt>
      <dd>
        <ul className="pl-chips-static">
          {items.map((tag) => (
            <li key={tag.id}>{tag.label}</li>
          ))}
        </ul>
      </dd>
    </div>
  ));
}
