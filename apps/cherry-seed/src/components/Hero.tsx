import { Link } from "@tanstack/react-router";
import { Heart } from "lucide-react";
import { useState } from "react";

import { settings } from "@/config/settings";

// Ported from the original Cherishly front page: hearts float up behind a glassy panel, and one of
// the preset's figures (five for Cherry and Leo) stands on top of it, picked at random for each visit.

export function FloatingHearts({ count = 25 }: { count?: number }) {
  return (
    <div className="pl-hearts" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <Heart
          key={i}
          className="pl-heart"
          fill="currentColor"
          strokeWidth={0}
          style={{
            left: `${(i * 9) % 100}%`,
            top: `${100 + i * 6}%`,
            width: `${24 + (i % 4) * 16}px`,
            height: `${24 + (i % 4) * 16}px`,
            animationDelay: `${i * 0.2}s`,
            animationDuration: `${5 + (i % 3) * 1.5}s`,
          }}
        />
      ))}
    </div>
  );
}

// The server picks the figure and writes its number on the picture; the browser reads that number
// back while it takes over the page, so both agree and the figure is there without JavaScript.
// On a visit that starts somewhere else and comes here, the browser picks one itself.
function initialFigure(): number {
  if (typeof document !== "undefined") {
    const v = document.querySelector<HTMLElement>(".pl-hero-figure img")?.dataset["figure"];
    if (v !== undefined)
      return Math.min(settings().figures.length - 1, Math.max(0, Number(v) || 0));
  }
  return Math.floor(Math.random() * settings().figures.length);
}

export function Hero() {
  const [figure] = useState(initialFigure);
  const figures = settings().figures;
  const f = figures[figure] ?? figures[0];

  return (
    <section className="pl-hero" aria-labelledby="hero-title">
      <FloatingHearts />
      <div className="pl-hero-vignette" aria-hidden="true" />
      <div className="pl-hero-in">
        <div className="pl-hero-figure">
          <img
            src={f.src}
            alt={f.alt}
            width={716}
            height={783}
            decoding="async"
            fetchPriority="high"
            data-figure={figure}
          />
        </div>
        <div className="pl-hero-panel">
          <h1 id="hero-title" className="pl-gradient-text">
            Find your kind of together
          </h1>
          <p className="pl-hero-sub">
            Single, a couple or a group, any gender, any orientation, in person or in VR. You only
            meet people who want the same kind of together as you.
          </p>
          <div className="pl-hero-cta">
            <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-xl">
              Create your profile
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
