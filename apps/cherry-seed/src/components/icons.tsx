import type { SVGProps } from "react";

import { settings } from "@/config/settings";

// The product's mark (Cherishly's, by default): a flame inside a heart. The flame is the listing you turn on; `lit={false}`
// shows it switched off (greyed), for a listing that is off or a page that found nothing.
export function HeartMark({
  lit = true,
  size = 28,
  className = "",
}: {
  lit?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={size > 48 ? settings().logo.large : settings().logo.small}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      className={`pl-mark ${lit ? "" : "is-off"} ${className}`.trim()}
    />
  );
}

// The door in the consent panel. When the last yes arrives it swings open once.
export function DoorIcon({
  open,
  swing = false,
  size = 44,
}: {
  open: boolean;
  swing?: boolean;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 48 56"
      width={size}
      height={(size * 56) / 48}
      aria-hidden="true"
      focusable="false"
      className={`pl-door ${open ? "is-open" : ""} ${swing ? "is-swinging" : ""}`}
    >
      <rect
        x="6"
        y="4"
        width="36"
        height="48"
        rx="3"
        style={{ fill: "var(--surface)", stroke: "var(--ink-soft)" }}
        strokeWidth="2"
      />
      {open ? (
        <rect
          x="9"
          y="7"
          width="30"
          height="42"
          rx="1.5"
          style={{ fill: "var(--accent-2)" }}
          opacity="0.85"
        />
      ) : null}
      <g className="pl-door-leaf">
        <rect x="9" y="7" width="30" height="42" rx="1.5" style={{ fill: "var(--accent)" }} />
        {[
          [13, 12, 9, 13],
          [26, 12, 9, 13],
          [13, 29, 9, 15],
          [26, 29, 9, 15],
        ].map(([x, y, w, h]) => (
          <rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width={w}
            height={h}
            rx="1"
            fill="none"
            stroke="#ffffff"
            strokeOpacity="0.55"
            strokeWidth="1.2"
          />
        ))}
        <circle cx="34" cy="30" r="1.6" fill="#ffffff" />
      </g>
    </svg>
  );
}

export function CheckIcon({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        d="M3 8.5l3.2 3.2L13 4.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CrossIcon({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        d="M4 4l8 8M12 4l-8 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function HourglassIcon({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        d="M4 2h8M4 14h8M5 2c0 3.5 6 3.5 6 6s-6 2.5-6 6M11 2c0 3.5-6 3.5-6 6s6 2.5 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function MenuIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" focusable="false">
      <circle cx="4" cy="10" r="1.6" fill="currentColor" />
      <circle cx="10" cy="10" r="1.6" fill="currentColor" />
      <circle cx="16" cy="10" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function TabIcon({
  name,
}: {
  name: "browse" | "likes" | "chats" | "home" | "protocol" | "listing";
}) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  } as const;
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      {name === "browse" ? (
        <>
          <path d="M3 21h18M5 21V10l5-4 5 4v11M15 21v-8h4v8" {...common} />
          <path d="M8 13h4M8 17h4" {...common} />
        </>
      ) : name === "likes" ? (
        <>
          <rect x="5" y="3" width="14" height="18" rx="2" {...common} />
          <circle cx="15.5" cy="12" r="1" fill="currentColor" />
          <path d="M9 8h3" {...common} />
        </>
      ) : name === "chats" ? (
        <path
          d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 13.5zM8.5 9.5h7M8.5 12.5h4"
          {...common}
        />
      ) : name === "home" ? (
        <path d="M4 11l8-7 8 7M6 10v10h12V10M10 20v-6h4v6" {...common} />
      ) : name === "listing" ? (
        <path
          d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2zM12 16.5c-1.6 0-2.6-1.1-2.6-2.5 0-1.6 1.4-2.4 1.6-4 1.6 1 3.6 2.4 3.6 4 0 1.4-1 2.5-2.6 2.5z"
          {...common}
        />
      ) : (
        <>
          <path d="M6 3h9l3 3v15H6zM15 3v3h3M9 11h6M9 15h6" {...common} />
        </>
      )}
    </svg>
  );
}
