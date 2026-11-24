type Value = Record<string, unknown>;
export type InterestChange = { memberKey: string; interests: string[]; previous: string[] };

const normal = (text: string) => text.trim().toLowerCase();

function terms(value: unknown): (Value & { value: string })[] {
  return Array.isArray(value)
    ? value.filter((term): term is Value & { value: string } =>
      term && typeof term === "object" && typeof term.value === "string")
    : [];
}

function sameWords(observed: Set<string>, expected: string[]): boolean {
  const words = new Set(expected.map(normal).filter(Boolean));
  return observed.size === words.size && [...observed].every((word) => words.has(word));
}

/** Apply a Cherishly-validated edit without rewriting other portable fields or another member. */
export function patchProfileInterests(
  profile: Value,
  changes: InterestChange[],
): { profile: Value; changes: InterestChange[]; changed: boolean } | null {
  if (profile["$type"] !== "com.opendatingprotocol.profile" || !Array.isArray(profile.people))
    return null;
  const pending = new Map(changes.map((change) => [change.memberKey, change]));
  const resolved: InterestChange[] = [];
  const people: Value[] = [];
  let changed = false;
  for (const member of profile.people as Value[]) {
    if (!member || typeof member !== "object") return null;
    const memberKey = typeof member.memberKey === "string" ? member.memberKey : "";
    const change = pending.get(memberKey);
    if (!change) {
      people.push(member);
      continue;
    }
    const old = terms(member.interests);
    const observed = new Set(old.map((term) => normal(term.value)).filter(Boolean));
    const alreadySaved = sameWords(observed, change.interests);
    if (!alreadySaved && !sameWords(observed, change.previous)) return null;
    if (alreadySaved) people.push(member);
    else {
      const interests = change.interests.map((value) => {
        const retained = old.find((term) => normal(term.value) === normal(value));
        return { ...retained, value };
      });
      people.push({ ...member, interests });
      changed = true;
    }
    resolved.push(change);
    pending.delete(memberKey);
  }
  return pending.size ? null : { profile: { ...profile, people }, changes: resolved, changed };
}
