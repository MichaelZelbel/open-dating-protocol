import { createFileRoute } from "@tanstack/react-router";
import { passwordRange } from "@/lib/password-range";

// The breach check for the password field, through Cherishly's own server (src/lib/password-range.ts).
export const Route = createFileRoute("/password-check/$prefix")({
  server: {
    handlers: {
      GET: ({ params }) => passwordRange(params.prefix),
    },
  },
});
