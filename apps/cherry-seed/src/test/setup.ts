import "@testing-library/jest-dom/vitest";
import { BRAND } from "@/lib/brand-defaults";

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
