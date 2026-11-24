import type { Preset } from "../preset";

const preset: Preset = {
  id: "cherry-seed",
  name: "Cherry Seed",
  vars: {
    "--canvas": "#fdf8f6",
    "--ink": "#3d2b2e",
    "--ink-soft": "#745a5e",
    "--accent": "#b8232f",
    "--accent-ink": "#ffffff",
    "--accent-2": "#d9774f",
    "--gradient-start": "#d1453b",
    "--gradient-end": "#8e2a5b",
    "--sky-top": "#ffd8d0",
    "--sky-mid": "#fff1ee",
    "--sky-bottom": "#fff8f2",
    "--sky-lilac": "#f8ece6",
    "--glow-rgb": "209, 69, 59",
    "--blush": "#fff1ee",
    "--lilac": "#f8ece6",
    "--surface-2": "#f6efec",
    "--wall": "#fcf3f0",
    "--wood": "#d9774f",
    "--line": "rgba(209, 69, 59, 0.2)",
    "--line-strong": "rgba(209, 69, 59, 0.4)",
    "--font-sans":
      'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
    "--font-display":
      'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
  },
  logo: { small: "/presets/cherry-seed/logo.svg", large: "/presets/cherry-seed/logo.svg" },
  icons: {
    favicon: "/presets/cherry-seed/icon.svg",
    icon192: "/presets/cherry-seed/icon.svg",
    appleTouch: "/presets/cherry-seed/icon.svg",
  },
  socialCard: "/presets/cherry-seed/social-card.svg",
  figures: [{ src: "/presets/cherry-seed/figure.svg", alt: "" }],
  assistantFigure: { src: "/presets/cherry-seed/figure.svg", alt: "" },
  finalFigure: { src: "/presets/cherry-seed/figure.svg", alt: "" },
  supportEmail: "",
  mailFrom: "",
  siteUrl: "",
  legal: "operator",
};

export default preset;
