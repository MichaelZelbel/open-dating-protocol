import { settings } from "./settings";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** One plain page, without the app, naming the settings the backend still needs. */
export function renderMissingSettingsPage(name: string, missing: string[]): string {
  const items = missing.map((m) => `<li><code>${escapeHtml(m)}</code></li>`).join("");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(name)} is not set up yet</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { font: 16px/1.5 system-ui, -apple-system, sans-serif; margin: 0; padding: 2rem; color: #222; }
      main { max-width: 36rem; margin: 10vh auto; }
      code { background: #f0f0f0; padding: 0.1rem 0.3rem; border-radius: 4px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(name)} is not set up yet</h1>
      <p>This server has no backend to talk to. Set these in the server's environment and restart it:</p>
      <ul>${items}</ul>
    </main>
  </body>
</html>`;
}

/**
 * The response for a request the app cannot serve because the backend is not set, or null when it
 * can. Pages get the plain page; the assistant door (/mcp) gets a JSON-RPC error with the same words.
 */
export function missingSettingsResponse(request: Request): Response | null {
  const s = settings();
  if (s.missing.length === 0) return null;
  const path = new URL(request.url).pathname;
  if (path === "/mcp") {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: `Not set up: ${s.missing.join(", ")} missing` },
      },
      { status: 503 },
    );
  }
  if (!(request.headers.get("accept") ?? "").includes("text/html")) return null;
  return new Response(renderMissingSettingsPage(s.name, s.missing), {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
