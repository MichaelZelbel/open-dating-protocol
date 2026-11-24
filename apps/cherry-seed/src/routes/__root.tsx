import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { GATE_SCRIPT } from "../lib/consent";
import { Shell } from "../components/Chrome";
import { HeartMark } from "../components/icons";
import { DemoProvider } from "../state/demo";
import { AUTH_STORAGE_KEY } from "../lib/cherishly/client";
import { lookCss, settings, settingsScript } from "../config/settings";

const DESCRIPTION =
  "Dating for every kind of together: singles, couples and groups, in person or in VR. You only meet people who want what you want.";
const AUTH_HINT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(AUTH_STORAGE_KEY)}))document.documentElement.setAttribute("data-auth-hint","true")}catch{}`;

function iconType(href: string): string {
  return href.endsWith(".svg") ? "image/svg+xml" : "image/png";
}

function NotFoundComponent() {
  return (
    <main id="main" className="pl-notfound">
      <HeartMark lit={false} size={64} />
      <h1>There is nothing at this address.</h1>
      <p>The page you asked for does not exist, or it moved.</p>
      <div className="pl-row">
        <Link to="/" className="pl-btn pl-btn-ink">
          Back to the start
        </Link>
        <Link to="/signin" className="pl-btn pl-btn-ghost">
          Sign in
        </Link>
      </div>
    </main>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <main id="main" className="pl-notfound">
      <HeartMark lit={false} size={64} />
      <h1>This page did not load.</h1>
      <p>Something went wrong on our side. Try again, or go back to the start.</p>
      <div className="pl-row">
        <button
          type="button"
          className="pl-btn pl-btn-ink"
          onClick={() => {
            router.invalidate();
            reset();
          }}
        >
          Try again
        </button>
        <a href="/" className="pl-btn pl-btn-ghost">
          Back to the start
        </a>
      </div>
    </main>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => {
    const { name, vars, socialCard, icons } = settings();
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { title: name },
        { name: "description", content: DESCRIPTION },
        { name: "theme-color", content: vars["--blush"] },
        { name: "color-scheme", content: "light" },
        { property: "og:title", content: name },
        { property: "og:description", content: DESCRIPTION },
        { property: "og:type", content: "website" },
        { property: "og:image", content: socialCard },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: name },
        { name: "twitter:description", content: DESCRIPTION },
        { name: "twitter:image", content: socialCard },
      ],
      links: [
        { rel: "stylesheet", href: appCss },
        { rel: "icon", href: icons.favicon, sizes: "any" },
        { rel: "icon", href: icons.icon192, type: iconType(icons.icon192), sizes: "192x192" },
        { rel: "apple-touch-icon", href: icons.appleTouch },
      ],
    };
  },
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" style={{ colorScheme: "light" }}>
      <head>
        {/* must run before the host's analytics script: see src/lib/consent.ts */}
        <script dangerouslySetInnerHTML={{ __html: settingsScript(settings()) }} />
        <script dangerouslySetInnerHTML={{ __html: GATE_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: AUTH_HINT_SCRIPT }} />
        <HeadContent />
        {/* after the stylesheet, so the preset's values win; the first paint already has them */}
        <style id="app-look" dangerouslySetInnerHTML={{ __html: lookCss(settings()) }} />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <DemoProvider>
        <Shell>
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          <Outlet />
        </Shell>
      </DemoProvider>
    </QueryClientProvider>
  );
}
