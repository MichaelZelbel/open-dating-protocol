import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { projectFeedEvents } from "./feed.ts";

Deno.test("a transient projection failure never skips a later deletion", async () => {
  const events = [{ seq: 1, removed: false }, { seq: 2, removed: true }];
  let cursor = 0;
  let failDelete = true;
  const applied: number[] = [];
  const project = async (event: typeof events[number]) => {
    if (event.removed && failDelete) throw new Error("temporary PDS outage");
    applied.push(event.seq);
  };
  const persist = async (next: number) => { cursor = next; };
  await assertRejects(() => projectFeedEvents(events, cursor, project, persist), Error, "temporary PDS outage");
  assertEquals(cursor, 1);
  failDelete = false;
  await projectFeedEvents(events.filter((event) => event.seq > cursor), cursor, project, persist);
  assertEquals(cursor, 2);
  assertEquals(applied, [1, 2]);
});
