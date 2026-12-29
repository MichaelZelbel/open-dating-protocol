import { appName } from "@/config/settings";
import { siteOrigin } from "@/lib/mcp-address";
import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runAfterSaveForKey } from "@/extensions/registry";
import { queuesCheck } from "@/lib/cherishly/check-queue";
import { clientOf } from "@/protocol/client-address";
import { mcpHandle, toResponse } from "@/protocol/mcp";
import { MAX_BODY_BYTES, readCappedText } from "@/protocol/body-limit";
import { ProtocolError } from "@/protocol/rules";
import { addressAsTyped } from "@/lib/forward";
import { ownDoorFor } from "@/extensions/registry";

// The assistant door. Streamable HTTP, JSON responses, no SSE. See src/protocol/mcp.ts.
// With a personal key (?key=... or "Authorization: Bearer ...") the request acts for that one person
// on the shared browse in the database (src/lib/cherishly/mcp-key.ts). Without a key it is the
// anonymous in-memory demo.
function requestId(text: string): string | number | null {
  try {
    const id = (JSON.parse(text) as { id?: unknown }).id;
    return typeof id === "string" || typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

function rpcError(status: number, message: string, id: string | number | null): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32600, message } }), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });
}

function keyOf(request: Request, url: URL): string | null {
  const q = url.searchParams.get("key");
  if (q) return q.trim();
  const auth = request.headers.get("authorization");
  const m = auth ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  return m?.[1]?.trim() || null;
}

async function handle({ request }: { request: Request }): Promise<Response> {
  // togethertest.org/mcp (reached through the proxy, which names the address in x-original-host) is
  // the Together Test's own door, answered here as typed. Every other address is the member door.
  const own = ownDoorFor(addressAsTyped(request)?.hostname);
  if (own) return own.handle(request);
  if (request.method !== "POST")
    return toResponse(await mcpHandle(request.method, request.headers.get("mcp-session-id"), ""));

  const read = await readCappedText(request, MAX_BODY_BYTES);
  if (read === null)
    return rpcError(
      413,
      `That request is too large. ${appName()} accepts at most ${MAX_BODY_BYTES / 1024} KB per request.`,
      null,
    );
  const text = read;
  const url = new URL(request.url);
  const key = keyOf(request, url);
  if (!key)
    return toResponse(
      await mcpHandle("POST", request.headers.get("mcp-session-id"), text, {
        client: clientOf(request),
      }),
    );

  const { anonClient } = await import("@/lib/cherishly/client");
  const { mcpForKey } = await import("@/lib/cherishly/mcp-key");
  const client = anonClient();
  const requestManagedSpace = async (body: Record<string, unknown>, fallback: string) => {
    const { data, error } = await client.functions.invoke("odp-managed", {
      body: { ...body, key },
    });
    if (!error && data?.ok) return data;
    const context = error && "context" in error ? error.context : null;
    const refusal =
      context instanceof Response
        ? ((await context.json().catch(() => null)) as { code?: string; error?: string } | null)
        : null;
    throw new ProtocolError(refusal?.code ?? "space_write", refusal?.error ?? fallback);
  };
  let reply;
  let profileWritten = false;
  try {
    reply = await mcpForKey(
      async (fn, args) => {
        const { data, error } = await client.rpc(fn, args);
        if (!error && queuesCheck(fn)) profileWritten = true;
        return { data, error };
      },
      key,
      text,
      async (profileId, people) => {
        await requestManagedSpace(
          { operation: "assistant-interests", profileId, people },
          `${appName()} could not save the portable interests. Try again.`,
        );
        profileWritten = true;
      },
      {
        get: async () =>
          (
            await requestManagedSpace(
              { operation: "assistant-intimate-settings" },
              `${appName()} could not read your intimate settings. Try again.`,
            )
          ).settings,
        save: async (settings) => {
          await requestManagedSpace(
            { operation: "assistant-save-intimate-settings", settings },
            `${appName()} could not save your intimate settings. Try again.`,
          );
        },
        view: async (personIds) =>
          (
            await requestManagedSpace(
              { operation: "assistant-intimate-view", personIds },
              `${appName()} could not read those intimate tags. Try again.`,
            )
          ).tagsByPerson,
      },
      {
        call: async (operation, args = {}) => {
          const result = await requestManagedSpace(
            { operation: `assistant-${operation}`, args },
            `${appName()} could not complete that profile-home action. Try again.`,
          );
          if (
            operation === "create-profile" ||
            (operation === "change" && queuesCheck(String(args["action"])))
          )
            profileWritten = true;
          return result;
        },
      },
    );
  } catch (e) {
    console.error(e);
    return rpcError(
      503,
      `${appName()} could not reach its database. Try again in a moment.`,
      requestId(text),
    );
  }
  if (!reply)
    return rpcError(
      401,
      "This assistant address does not work (any more). Make a new one in Your account in the app and give your assistant that.",
      requestId(text),
    );
  if (profileWritten) await checkWrittenProfile(client, key);
  return toResponse(reply);
}

// Waits for what the extensions do after a save (the automatic check), because the worker can drop
// work that outlives its response. An outage or a slow answer only ends the wait: the profile is
// checked by the two-minute schedule either way.
async function checkWrittenProfile(client: SupabaseClient, key: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      runAfterSaveForKey(client, key),
      new Promise((resolve) => (timer = setTimeout(resolve, 15_000))),
    ]);
  } catch (e) {
    console.error(e);
  } finally {
    clearTimeout(timer);
  }
}

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
      DELETE: handle,
      OPTIONS: handle,
    },
  },
});
