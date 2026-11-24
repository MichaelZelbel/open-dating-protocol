export type SpaceMember = { memberKey?: unknown; name?: unknown; age?: unknown };

/** The signed-in member is selected by stable key, never by position or biography. */
export function ownerMemberIndex(source: SpaceMember[], selectedKey: string): number {
  const indices = source.flatMap((member, index) => member.memberKey === selectedKey ? [index] : []);
  return indices.length === 1 ? indices[0]! : -1;
}

export function joinedMemberAppearsLater(source: SpaceMember[], afterIndex: number,
  keys: (string | null | undefined)[]): boolean {
  return source.slice(afterIndex + 1).some((candidate) =>
    typeof candidate.memberKey === "string" && keys.includes(candidate.memberKey));
}
