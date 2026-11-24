import { createFileRoute } from "@tanstack/react-router";
import { clientMetadata } from "@/lib/open-dating/client-metadata";
import { appId, appName, primarySpaceUri } from "@/lib/open-dating/server-settings";

// Replaces the static public file so each site names itself and its own home.
export const Route = createFileRoute("/odp-client-metadata.json")({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => {
        try {
          appId(); // An invalid ODP_APP_ID must not serve a document for some other identity.
          return Response.json(clientMetadata(new URL(request.url).origin, appName(), primarySpaceUri()), {
            headers: { "cache-control": "public, max-age=300" },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "The site settings are invalid";
          console.error(message);
          return Response.json({ error: message }, { status: 500, headers: { "cache-control": "no-store" } });
        }
      },
    },
  },
});
