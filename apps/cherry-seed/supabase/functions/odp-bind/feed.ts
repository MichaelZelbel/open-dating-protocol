/** Commit a change-feed cursor only after that event's projection succeeds. */
export async function projectFeedEvents<T extends { seq: number }>(
  events: T[], after: number, project: (event: T) => Promise<void>, persist: (cursor: number) => Promise<void>,
): Promise<number> {
  let cursor = after;
  for (const event of events) {
    if (!Number.isSafeInteger(event.seq) || event.seq <= cursor)
      throw new Error("Space feed returned an invalid sequence");
    await project(event);
    await persist(event.seq);
    cursor = event.seq;
  }
  return cursor;
}
