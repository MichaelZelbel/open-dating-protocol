import type { ReactNode } from "react";

// The shell every legal page shares: a plain, readable article inside the site's header and footer.
export function LegalPage({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <main id="main" className="pl-legal">
      <h1>{title}</h1>
      <p className="pl-legal-updated">
        Last updated: {updated}
        <button type="button" className="pl-linkbtn" onClick={() => window.print()}>
          Print or save as PDF
        </button>
      </p>
      <article>{children}</article>
    </main>
  );
}
