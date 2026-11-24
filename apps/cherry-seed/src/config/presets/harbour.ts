import type { Preset } from "../preset";

const preset: Preset = {
  id: "harbour",
  name: "Harbour",
  vars: {
    "--canvas": "#f7fafc",
    "--ink": "#22344a",
    "--ink-soft": "#4f6479",
    "--accent": "#1f5fa8",
    "--accent-ink": "#ffffff",
    "--accent-2": "#3aa6c9",
    "--gradient-start": "#2f7fc4",
    "--gradient-end": "#1d3f8f",
    "--sky-top": "#cfe4f7",
    "--sky-mid": "#eef5fc",
    "--sky-bottom": "#f6fafd",
    "--sky-lilac": "#e3ecf8",
    "--glow-rgb": "47, 127, 196",
    "--blush": "#eef5fc",
    "--lilac": "#e3ecf8",
    "--surface-2": "#eef3f8",
    "--wall": "#f1f6fb",
    "--wood": "#3aa6c9",
    "--line": "rgba(47, 127, 196, 0.2)",
    "--line-strong": "rgba(47, 127, 196, 0.4)",
    "--font-sans":
      'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
    "--font-display": 'ui-serif, Georgia, "Times New Roman", serif',
  },
  logo: { small: "/presets/harbour/logo.svg", large: "/presets/harbour/logo.svg" },
  icons: {
    favicon: "/presets/harbour/icon.svg",
    icon192: "/presets/harbour/icon.svg",
    appleTouch: "/presets/harbour/icon.svg",
  },
  socialCard: "/presets/harbour/social-card.svg",
  figures: [{ src: "/presets/harbour/figure.svg", alt: "" }],
  assistantFigure: { src: "/presets/harbour/figure.svg", alt: "" },
  finalFigure: { src: "/presets/harbour/figure.svg", alt: "" },
  supportEmail: "",
  mailFrom: "",
  siteUrl: "",
  legal: "operator",
};

export default preset;
