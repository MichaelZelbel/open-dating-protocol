import { appName } from "@/config/settings";
import { useEffect, useState } from "react";
import { IntimateTagPicker } from "@/components/TagPicker";
import { myIntimateTags, saveIntimateTags, type IntimateTagSettings } from "@/lib/cherishly/api";
import { scopeIntimateSettings } from "@/lib/cherishly/intimate-tags";
import { fetchAppId } from "@/lib/open-dating/app-id";
import type { ConnectedApp } from "@/lib/open-dating/profile-sharing";

function errorText() {
  return `Could not reach ${appName()}. Try again.`;
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((part) => b.includes(part));

const sameSettings = (a: IntimateTagSettings, b: IntimateTagSettings) =>
  a.show === b.show &&
  a.visibility === b.visibility &&
  sameList(a.tags, b.tags) &&
  sameList(a.appIds, b.appIds);

type Props = {
  onSaved: () => void;
  /** whether a choice here is waiting for its own save button */
  onUnsaved?: ((unsaved: boolean) => void) | undefined;
};

export function IntimateTagsEditor({ onSaved, onUnsaved }: Props) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="pl-details pl-intimate-tags"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>Your intimate tags (optional)</summary>
      <div className="pl-details-body">
        {opened ? <IntimateSettings onSaved={onSaved} onUnsaved={onUnsaved} /> : null}
      </div>
    </details>
  );
}

function IntimateSettings({ onSaved, onUnsaved }: Props) {
  const [settings, setSettings] = useState<IntimateTagSettings | null>(null);
  const [original, setOriginal] = useState<IntimateTagSettings | null>(null);
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [appId, setAppId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.all([fetchAppId(), myIntimateTags()])
      .then(([id, result]) => {
        if (!current) return;
        if (result.ok) {
          setAppId(id);
          setApps(result.apps);
          setSettings(result.settings);
          setOriginal(result.settings);
        } else {
          setFailure(result.error);
        }
      })
      .catch(() => {
        if (current) setFailure(errorText());
      });
    return () => {
      current = false;
    };
  }, [attempt]);

  const changed = Boolean(settings && original && !sameSettings(original, settings));
  useEffect(() => {
    onUnsaved?.(changed);
    return () => onUnsaved?.(false);
  }, [changed, onUnsaved]);

  if (!settings) {
    return failure ? (
      <div className="pl-interest-choices">
        <p className="pl-error" role="alert">
          {failure}
        </p>
        <button
          type="button"
          className="pl-btn pl-btn-ghost"
          onClick={() => {
            setFailure("");
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </button>
      </div>
    ) : (
      <p className="pl-meta" role="status">
        Loading your settings&hellip;
      </p>
    );
  }

  const change = (partial: Partial<IntimateTagSettings>) => {
    setSaved(false);
    setFailure("");
    setSettings({ ...settings, ...partial });
  };
  const note = changed ? "Save here to keep your intimate changes." : "";
  const needsApp = settings.visibility === "matches" && settings.appIds.length === 0;
  const save = async () => {
    setBusy(true);
    setFailure("");
    try {
      const result = await saveIntimateTags(settings);
      if (!result.ok) {
        setFailure(result.error);
        if (result.code === "bad_tags") {
          const latest = await myIntimateTags();
          if (latest.ok) {
            setApps(latest.apps);
            setSettings(scopeIntimateSettings(settings, latest.apps, appId));
          }
        }
        return;
      }
      setApps(result.apps);
      setSettings(result.settings);
      setOriginal(result.settings);
      setSaved(true);
      onSaved();
    } catch {
      setFailure(errorText());
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="pl-fieldset pl-intimate-content" disabled={busy}>
      <legend className="pl-sr">Intimate settings</legend>
      <p className="pl-lede-sm">
        These optional tags are kept privately in your own account. They start hidden. You can
        choose who sees them and where. To see someone else's tags, turn on viewing and share at
        least one tag yourself.
      </p>
      <div className="pl-intimate-access">
        <label className="pl-check">
          <input
            type="checkbox"
            checked={settings.show}
            onChange={(event) => change({ show: event.target.checked })}
          />
          Show intimate tags on other profiles
        </label>
        <label className="pl-interest-field">
          Who can see mine?
          <select
            value={settings.visibility}
            onChange={(event) => {
              const visibility = event.target.value;
              if (
                visibility === "nobody" ||
                visibility === "matches" ||
                visibility === "reciprocal"
              ) {
                const appIds = visibility === "nobody" ? [] : [appId];
                change({ visibility, appIds });
              }
            }}
          >
            <option value="nobody">Nobody</option>
            <option value="matches">Only my matches</option>
            <option value="reciprocal">{appName()} members who also share theirs</option>
          </select>
        </label>
        {settings.visibility === "matches" ? (
          <fieldset className="pl-fieldset pl-sharing-apps">
            <legend>Apps that can show these tags</legend>
            <p className="pl-meta">
              Your confirmed {appName()} matches can see these tags in the apps you both choose.
              They must also have chosen to share their own tags.
            </p>
            {apps.map(({ id, name }) => (
              <label className="pl-check" key={id}>
                <input
                  type="checkbox"
                  checked={settings.appIds.includes(id)}
                  onChange={(event) => {
                    const appIds = event.target.checked
                      ? [...settings.appIds, id]
                      : settings.appIds.filter((appId) => appId !== id);
                    change({ appIds });
                  }}
                />
                {name}
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>
      <IntimateTagPicker value={settings.tags} onChange={(tags) => change({ tags })} />
      <div className="pl-interest-choices">
        <button
          type="button"
          id="save-intimate"
          className="pl-btn pl-btn-ghost"
          disabled={busy || !changed || needsApp}
          onClick={() => void save()}
        >
          {busy ? "Saving" : "Save intimate settings"}
        </button>
        <p className={failure ? "pl-error" : "pl-meta"} role={failure ? "alert" : "status"}>
          {failure ||
            (saved
              ? "Intimate settings saved."
              : needsApp
                ? "Choose an app, or choose Nobody."
                : note)}
        </p>
      </div>
    </fieldset>
  );
}
