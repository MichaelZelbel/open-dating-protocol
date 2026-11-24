// Nitro's own request handler answers an address with broken percent-encoding with a bare 400
// before src/server.ts runs. Put the unmatched path in its place first, so the site's not-found
// page (status 404) is what shows. See src/lib/address.ts.
import { definePlugin } from "nitro";

import { withSafeAddress } from "./lib/address";

export default definePlugin((nitroApp) => {
  const fetch = nitroApp.fetch;
  nitroApp.fetch = (request) => fetch(withSafeAddress(request));
});
