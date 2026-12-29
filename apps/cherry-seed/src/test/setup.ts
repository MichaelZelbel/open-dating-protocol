import "@testing-library/jest-dom/vitest";
import { BRAND } from "@/lib/brand-defaults";
// Some tests call the functions themselves: the same values for those.
import "../../supabase/functions/_shared/test-brand";

// Cherry Seed builds no brand in (src/lib/brand-defaults.ts is a stand-in that leaves every value
// unset). These tests were written against a deployed app that does, so they run with the values
// they expect set, as an operator would set them (docs/self-host.md).
Object.assign(BRAND, {
  appId: "cherishly",
  appName: "Cherishly",
  pdsUrl: "https://pds.opendatingprotocol.com",
  spaceUri: "at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main",
});
// The name of the app, as an operator sets it (the preset would say "Cherry Seed").
process.env["APP_NAME"] = "Cherishly";
// Its backend, which every deployed app names. Nothing is there: a test that needs an answer makes one up.
process.env["APP_SUPABASE_URL"] = "https://backend.example.test";
process.env["APP_SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_for_tests";

// Server tests run in the node environment (// @vitest-environment node), where there is no window.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    value: () => {},
  });

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}

// What one test leaves in the tab must not reach the next.
if (typeof window !== "undefined") {
  afterEach(() => {
    window.sessionStorage.clear();
  });
}
