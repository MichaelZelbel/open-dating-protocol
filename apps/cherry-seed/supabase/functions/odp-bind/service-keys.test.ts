import { assertEquals } from "jsr:@std/assert@1";
import { handle } from "./index.ts";

// The two operations that take a shared key instead of a member's session: queuedMedia (the service
// role, for the picture check) and the scheduled refresh (the webhook token, or a home's own).

const SERVICE = "fixture-service-key";
const WEBHOOK = "fixture-webhook-token-fixture-webhook-token";

async function withEnv<T>(
  env: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const old = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const);
  const originalFetch = globalThis.fetch;
  try {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
    // nothing reaches the database or any server: every request is answered "refused" here
    // (a plain 400: the database client retries a network error or a 503 for seconds)
    globalThis.fetch = () =>
      Promise.resolve(Response.json({ message: "no network in this test" }, { status: 400 }));
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of old) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

const post = (body: unknown, authorization?: string) =>
  handle(
    new Request("https://db.test.invalid/functions/v1/odp-bind", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization === undefined ? {} : { authorization }),
      },
      body: JSON.stringify(body),
    }),
  );

const queued = { operation: "queuedMedia", householdId: "hh_x", cid: "bafkreiexample" };

Deno.test(
  "queuedMedia refuses a caller with no key even when the old service-role setting is unset",
  async () => {
    await withEnv(
      {
        SUPABASE_URL: "https://db.test.invalid",
        SUPABASE_SECRET_KEYS: JSON.stringify({ default: SERVICE }),
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      },
      async () => {
        assertEquals((await post(queued)).status, 401);
        assertEquals((await post(queued, "Bearer ")).status, 401);
        assertEquals((await post(queued, "Bearer not-the-key")).status, 401);
        assertEquals((await post(queued, `Bearer ${SERVICE}x`)).status, 401);
        // the right key gets past the check (and then meets the fixture's closed network)
        assertEquals((await post(queued, `Bearer ${SERVICE}`)).status === 401, false);
      },
    );
  },
);

Deno.test("queuedMedia refuses everyone when no service key is set at all", async () => {
  await withEnv(
    {
      SUPABASE_URL: "https://db.test.invalid",
      SUPABASE_SECRET_KEYS: undefined,
      SUPABASE_SERVICE_ROLE_KEY: undefined,
    },
    async () => {
      assertEquals((await post(queued)).status, 401);
      assertEquals((await post(queued, "Bearer undefined")).status, 401);
    },
  );
});

Deno.test(
  "the scheduled refresh takes only the webhook token, and an unset token takes nobody",
  async () => {
    const base = {
      SUPABASE_URL: "https://db.test.invalid",
      SUPABASE_SECRET_KEYS: JSON.stringify({ default: SERVICE }),
      ODP_PROFILE_HOMES: undefined,
      ODP_CHERISHLY_PROFILE_HOMES: undefined,
      ODP_CHERISHLY_WEBHOOK_TOKEN: undefined,
    };
    await withEnv({ ...base, ODP_WEBHOOK_TOKEN: WEBHOOK }, async () => {
      assertEquals((await post({ operation: "scheduled" })).status, 401);
      assertEquals((await post({ operation: "scheduled" }, "Bearer wrong")).status, 401);
      assertEquals(
        (await post({ operation: "scheduled" }, `Bearer ${WEBHOOK.slice(1)}`)).status,
        401,
      );
      assertEquals(
        (await post({ operation: "scheduled" }, `Bearer ${WEBHOOK}`)).status === 401,
        false,
      );
    });
    await withEnv({ ...base, ODP_WEBHOOK_TOKEN: undefined }, async () => {
      assertEquals((await post({ operation: "scheduled" }, "Bearer anything")).status, 401);
    });
  },
);
