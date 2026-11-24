import { appName } from "@/config/settings";
import { useEffect, useState } from "react";
import { downloadSpaceBackup } from "@/lib/open-dating/backup";
import { readProfileHomes, saveBackup, type ProfileHomes } from "@/lib/open-dating/homes";
import { downloadManagedRecovery } from "@/lib/open-dating/recovery";

const copiedAt = (iso: string) => {
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? "just now" : when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

/**
 * "Where your profile is kept". Nothing here has to be touched: Cherishly picked a main place and
 * a backup place when the profile was created. Everything is optional.
 */
export function ProfileHomeSettings() {
  const [homes, setHomes] = useState<ProfileHomes | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let here = true;
    void readProfileHomes().then((result) => {
      if (!here) return;
      if (result.ok) setHomes(result.homes);
      else setError(result.error);
    });
    return () => { here = false; };
  }, []);

  const change = async (next: { enabled?: boolean; backupHome?: string }) => {
    setBusy(true); setError("");
    const result = await saveBackup(next);
    if (result.ok) setHomes(result.homes); else setError(result.error);
    setBusy(false);
  };
  const download = async (run: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await run(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The download did not work. Try again."); }
    finally { setBusy(false); }
  };

  // No profile yet means nothing is kept anywhere yet, so there is nothing to show.
  if (!homes?.managed) return error ? <p role="alert" className="pl-banner">{error}</p> : null;
  const { backup, primary, options } = homes;
  return (
    <section className="pl-section" aria-labelledby="home">
      <h2 id="home">Where your profile is kept</h2>
      <p className="pl-meta">
        Your profile, pictures and videos are kept in your own storage, not only on {appName()}.
        Main place: <strong>{primary.name}</strong>.
      </p>
      {error && <p role="alert" className="pl-banner">{error}</p>}
      <div className="pl-switches">
        <label className="pl-switch">
          <input type="checkbox" role="switch" checked={backup.enabled} disabled={busy || options.length === 0}
            onChange={(event) => void change({ enabled: event.target.checked })} />
          <span className="pl-switch-track" aria-hidden="true" />
          <span className="pl-switch-text">
            <strong>Keep a backup copy</strong>
            <small>
              {backup.enabled && backup.home
                ? backup.active
                  ? `A second copy is kept at ${backup.home.name}.${backup.lastCopiedAt ? ` Last copied: ${copiedAt(backup.lastCopiedAt)}.` : ""}`
                  : `A second copy at ${backup.home.name} is being set up.`
                : "If the main place is ever lost, your profile is lost with it."}
            </small>
          </span>
        </label>
      </div>
      {backup.enabled && options.length > 1 && (
        <p>
          <label htmlFor="backup-place">Keep the backup at </label>
          <select id="backup-place" value={backup.home?.id ?? ""} disabled={busy}
            onChange={(event) => void change({ backupHome: event.target.value })}>
            {options.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
          </select>
        </p>
      )}
      <div className="pl-row">
        <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" disabled={busy}
          onClick={() => void download(downloadSpaceBackup)}>Download my profile and media</button>
        <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" disabled={busy}
          onClick={() => void download(downloadManagedRecovery)}>Download my account recovery file</button>
      </div>
      <p className="pl-fine">
        The recovery file holds the key to your stored profile. Keep it private. You never need it to use {appName()}.
      </p>
    </section>
  );
}
