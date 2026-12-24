import { useId } from "react";
import { appName } from "@/config/settings";
import { ADULTS_ONLY } from "@/lib/birth-date";

export type BirthDateValue = { day: string; month: string; year: string };
export const NO_BIRTH_DATE: BirthDateValue = { day: "", month: "", year: "" };

/**
 * "Date of birth" as three labelled fields, Day, Month and Year, with the number keyboard on a
 * phone and the browser's own birthday autofill. The question names no limit (src/lib/birth-date.ts).
 */
export function BirthDateFields({
  value,
  onChange,
  problemId,
}: {
  value: BirthDateValue;
  onChange: (v: BirthDateValue) => void;
  /** id of the element that shows a problem with the date: the fields are marked invalid and point to it */
  problemId?: string | undefined;
}) {
  const id = useId();
  const field = (key: keyof BirthDateValue, label: string, size: number, auto: string) => (
    <div className={`pl-dob-${key}`}>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input
        id={`${id}-${key}`}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete={auto}
        maxLength={size}
        aria-invalid={problemId ? true : undefined}
        aria-describedby={problemId}
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value.replace(/\D/g, "") })}
      />
    </div>
  );
  return (
    <fieldset
      className="pl-fieldset pl-dob"
      aria-describedby={problemId ? `${id}-hint ${problemId}` : `${id}-hint`}
    >
      <legend>Date of birth</legend>
      <p id={`${id}-hint`} className="pl-fine">
        For example, 14 3 1996.
      </p>
      <div className="pl-dob-fields">
        {field("day", "Day", 2, "bday-day")}
        {field("month", "Month", 2, "bday-month")}
        {field("year", "Year", 4, "bday-year")}
      </div>
    </fieldset>
  );
}

/** What a browser that answered with a date under 18 sees instead of the form, for a day. */
export function AdultsOnly() {
  return (
    <div className="pl-form pl-account-form pl-adults-only" role="status">
      <h2>{ADULTS_ONLY()}</h2>
      <p className="pl-fine">
        {appName()} is a place for adults to meet. Thank you for being honest, and take care.
      </p>
    </div>
  );
}
