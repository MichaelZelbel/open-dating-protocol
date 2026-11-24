import type { Preset } from "../preset";

const preset: Preset = {
  id: "meadow",
  name: "Meadow",
  vars: {
    "--canvas": "#f9fbf5",
    "--ink": "#2b3a2d",
    "--ink-soft": "#546656",
    "--accent": "#2f7d3a",
    "--accent-ink": "#ffffff",
    "--accent-2": "#8ab840",
    "--gradient-start": "#4c9a52",
    "--gradient-end": "#2d7f8c",
    "--sky-top": "#d7efc9",
    "--sky-mid": "#f1f8ec",
    "--sky-bottom": "#f8fbf2",
    "--sky-lilac": "#e6f3e8",
    "--glow-rgb": "76, 154, 82",
    "--blush": "#f1f8ec",
    "--lilac": "#e6f3e8",
    "--surface-2": "#eff4ea",
    "--wall": "#f3f8ee",
    "--wood": "#8ab840",
    "--line": "rgba(76, 154, 82, 0.2)",
    "--line-strong": "rgba(76, 154, 82, 0.4)",
    "--font-sans":
      'ui-rounded, "Nunito", ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
    "--font-display":
      'ui-rounded, "Nunito", ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
  },
  logo: { small: "/presets/meadow/logo.svg", large: "/presets/meadow/logo.svg" },
  icons: {
    favicon: "/presets/meadow/icon.svg",
    icon192: "/presets/meadow/icon.svg",
    appleTouch: "/presets/meadow/icon.svg",
  },
  socialCard: "/presets/meadow/social-card.svg",
  figures: [{ src: "/presets/meadow/figure.svg", alt: "" }],
  assistantFigure: { src: "/presets/meadow/figure.svg", alt: "" },
  finalFigure: { src: "/presets/meadow/figure.svg", alt: "" },
  supportEmail: "",
  mailFrom: "",
  siteUrl: "",
  legal: "operator",
};

export default preset;
