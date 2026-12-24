import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf8").replace(/\r\n/g, "\n");

// The rules behind two findings at 320px, measured in a headless browser with a wide font: the
// Protocol page's "See where your profile is kept" widened the page to 337px, and a signed-in
// member's name in the header showed one letter.
describe("narrow phones", () => {
  it("lets a long button on the Protocol page wrap inside its column", () => {
    expect(css).toMatch(
      /\.pl-protocol \.pl-btn\s*\{[^}]*white-space:\s*normal;[^}]*max-width:\s*100%;/,
    );
  });

  it("keeps only the heart of the wordmark next to a signed-in member's name below 360px", () => {
    const smallest = /@media \(max-width: 359px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(smallest).toMatch(
      /\.pl-bar-in:has\(\.pl-me\) \.pl-wordmark span\s*\{\s*display:\s*none;/,
    );
  });
});
