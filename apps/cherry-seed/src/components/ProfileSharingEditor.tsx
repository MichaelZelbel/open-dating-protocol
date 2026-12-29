import { appName } from "@/config/settings";
import { useEffect, useId, useState } from "react";
import { fetchAppId } from "@/lib/open-dating/app-id";
import {
  readProfileSharing,
  saveProfileSharing,
  type ConnectedApp,
  type ProfileSharing,
} from "@/lib/open-dating/profile-sharing";

const options: { mode: ProfileSharing["mode"]; label: string; hint: string }[] = [
  {
    mode: "cherishly-only",
    label: `${appName()} only`,
    hint: `Your profile can appear here on ${appName()}.`,
  },
  {
    mode: "selected",
    label: "Choose apps",
    hint: `Share on ${appName()} and the connected apps you pick.`,
  },
  {
    mode: "all",
    label: "All connected apps",
    hint: `Share on ${appName()} and every connected app, including apps that join later.`,
  },
];

function sameSharing(a: ProfileSharing, b: ProfileSharing): boolean {
  return (
    a.mode === b.mode &&
    a.appIds.length === b.appIds.length &&
    a.appIds.every((id) => b.appIds.includes(id))
  );
}

export const SharingLoading = () => (
  <p className="pl-meta" role="status">
    Loading sharing choices&hellip;
  </p>
);

/** `onUnsaved` tells the page around it whether a choice here is waiting for its own save button. */
export function ProfileSharingEditor({ onUnsaved }: { onUnsaved?: (unsaved: boolean) => void }) {
  const [appId, setAppId] = useState("");
  const [data, setData] = useState<{ sharing: ProfileSharing; apps: ConnectedApp[] } | null>(null);
  const [draft, setDraft] = useState<ProfileSharing | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ownAccount, setOwnAccount] = useState(false);
  const [saved, setSaved] = useState(false);
  const id = useId();

  useEffect(() => {
    let here = true;
    void readProfileSharing()
      .then(async (result) => {
        if (!here) return;
        if (!result.ok) {
          if (result.ownAccount) setOwnAccount(true);
          else setError(result.error);
          return;
        }
        const ownId = await fetchAppId();
        if (!here) return;
        setAppId(ownId);
        setData(result);
        setDraft(result.sharing);
      })
      .catch(() => {
        if (here) setError("Could not load sharing choices. Try again.");
      });
    return () => {
      here = false;
    };
  }, [retry]);

  const changed = Boolean(!ownAccount && data && draft && !sameSharing(data.sharing, draft));
  useEffect(() => {
    onUnsaved?.(changed);
    return () => onUnsaved?.(false);
  }, [changed, onUnsaved]);

  if (ownAccount) {
    return (
      <p className="pl-meta" role="status">
        {appName()} can’t change where your profile appears for a dating account you manage
        yourself.
      </p>
    );
  }

  if (!data || !draft) {
    return error ? (
      <div className="pl-sharing-actions">
        <p className="pl-error" role="alert">
          {error}
        </p>
        <button
          type="button"
          className="pl-btn pl-btn-ghost"
          onClick={() => {
            setError("");
            setRetry((attempt) => attempt + 1);
          }}
        >
          Try again
        </button>
      </div>
    ) : (
      <SharingLoading />
    );
  }

  const extraApps = data.apps.filter((app) => app.id !== appId);
  const selectedIds = draft.appIds.filter((appId) => extraApps.some((app) => app.id === appId));
  const needsApp = draft.mode === "selected" && selectedIds.length === 0;
  const save = async () => {
    setBusy(true);
    setError("");
    setSaved(false);
    const result = await saveProfileSharing({
      mode: draft.mode,
      appIds: draft.mode === "selected" ? selectedIds : [],
    });
    if (result.ok) {
      setData(result);
      setDraft(result.sharing);
      setSaved(true);
    } else if (result.ownAccount) setOwnAccount(true);
    else setError(result.error);
    setBusy(false);
  };

  function change(next: ProfileSharing) {
    setSaved(false);
    setError("");
    setDraft(next);
  }

  return (
    <fieldset className="pl-fieldset pl-sharing" disabled={busy} aria-describedby={`${id}-hint`}>
      <legend className="pl-sr">Profile sharing</legend>
      <p className="pl-lede-sm" id={`${id}-hint`}>
        Your profile is kept in your own account. Choose which apps can read and show it.
      </p>
      <div className="pl-sharing-options">
        {options.map(({ mode, label, hint }) => (
          <label className="pl-sharing-choice" key={mode}>
            <input
              type="radio"
              name={id}
              value={mode}
              checked={draft.mode === mode}
              disabled={mode === "selected" && extraApps.length === 0 && draft.mode !== "selected"}
              onChange={() => change({ mode, appIds: mode === "selected" ? selectedIds : [] })}
            />
            <span>
              <strong>{label}</strong>
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </div>
      {extraApps.length === 0 ? (
        <p className="pl-meta">{appName()} is the only connected app today.</p>
      ) : draft.mode === "selected" ? (
        <fieldset className="pl-fieldset pl-sharing-apps">
          <legend>Additional apps</legend>
          {extraApps.map((app) => (
            <label className="pl-check" key={app.id}>
              <input
                type="checkbox"
                checked={selectedIds.includes(app.id)}
                onChange={(event) => {
                  change({
                    ...draft,
                    appIds: event.target.checked
                      ? [...selectedIds, app.id]
                      : selectedIds.filter((appId) => appId !== app.id),
                  });
                }}
              />
              {app.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="pl-sharing-actions">
        <p className={error ? "pl-error" : "pl-meta"} role={error ? "alert" : "status"}>
          {error ||
            (saved
              ? "Sharing choices saved."
              : !changed
                ? ""
                : needsApp
                  ? "Choose an app, or another answer above."
                  : "Save here to apply your sharing choices.")}
        </p>
        <button
          type="button"
          id="save-sharing"
          className="pl-btn pl-btn-ghost"
          disabled={busy || !changed || needsApp}
          onClick={() => void save()}
        >
          {busy ? "Saving" : "Save sharing choices"}
        </button>
      </div>
    </fieldset>
  );
}
