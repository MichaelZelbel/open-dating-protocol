import { createFileRoute } from "@tanstack/react-router";
import { appId } from "@/lib/open-dating/server-settings";

// The site's app id for the browser. It is public: it only names the app in sharing choices.
export const Route = createFileRoute("/odp-app.json")({
  server: {
    handlers: {
      GET: () => {
        try {
          return Response.json({ appId: appId() }, { headers: { "cache-control": "public, max-age=300" } });
        } catch (error) {
          // A bad setting is said out loud, in the answer as well as the log.
          const message = error instanceof Error ? error.message : "The app id setting is invalid";
          console.error(message);
          return Response.json({ error: message }, { status: 500, headers: { "cache-control": "no-store" } });
        }
      },
    },
  },
});
