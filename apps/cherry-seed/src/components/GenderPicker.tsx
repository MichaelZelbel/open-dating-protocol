import { ANOTHER_WORD, WORD_GROUPS } from "@/protocol/matching";
import type { GenderDraft } from "@/lib/genders";

// "I am": every word as a chip in two small labelled groups (Gender, Also), any number can be on,
// and "Another word" (in the Gender group) opens a field for the person's own word. What is chosen
// is stored as exactly these words.
export function GenderPicker({
  legend,
  id,
  value,
  onChange,
}: {
  legend: string;
  id: string;
  value: GenderDraft;
  onChange: (d: GenderDraft) => void;
}) {
  const toggle = (w: string) =>
    onChange({
      ...value,
      words: value.words.includes(w) ? value.words.filter((x) => x !== w) : [...value.words, w],
    });
  return (
    <fieldset className="pl-fieldset">
      <legend>{legend}</legend>
      <p className="pl-fine">Choose every word that fits.</p>
      {WORD_GROUPS.map((g) => (
        <div key={g.label} className="pl-word-group" role="group" aria-labelledby={`${id}-group-${g.label}`}>
          <p className="pl-group-label" id={`${id}-group-${g.label}`}>
            {g.label}
          </p>
          <div className="pl-chips">
            {g.words.map((w) => (
              <button
                key={w}
                type="button"
                className="pl-chip"
                aria-pressed={value.words.includes(w)}
                onClick={() => toggle(w)}
              >
                {w}
              </button>
            ))}
            {g === WORD_GROUPS[0] ? (
              <button
                type="button"
                className="pl-chip"
                aria-pressed={value.own}
                onClick={() => onChange({ ...value, own: !value.own })}
              >
                {ANOTHER_WORD}
              </button>
            ) : null}
          </div>
        </div>
      ))}
      {value.own ? (
        <div className="pl-word">
          <label htmlFor={id}>Your own word</label>
          <input
            id={id}
            maxLength={40}
            placeholder="The word you use"
            value={value.ownWord}
            onChange={(e) => onChange({ ...value, ownWord: e.target.value })}
          />
        </div>
      ) : null}
    </fieldset>
  );
}
