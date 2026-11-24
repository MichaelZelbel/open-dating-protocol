// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { GenderPicker } from "@/components/GenderPicker";
import {
  draftFromGenders,
  genderDraftError,
  gendersFromDraft,
  noGenders,
  type GenderDraft,
} from "./genders";

function Picker() {
  const [draft, setDraft] = useState<GenderDraft>(noGenders);
  return (
    <>
      <GenderPicker legend="I am" id="own-word" value={draft} onChange={setDraft} />
      <output data-testid="stored">{JSON.stringify(gendersFromDraft(draft))}</output>
      <output data-testid="error">{genderDraftError(draft)}</output>
    </>
  );
}

describe("custom gender word", () => {
  it("opens an editable field and stores the typed word rather than the option label", () => {
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: "Another word" }));
    expect(screen.getByLabelText("Your own word")).toBeTruthy();
    expect(screen.getByTestId("error").textContent).toBe("Say the word you use for yourself.");
    fireEvent.change(screen.getByLabelText("Your own word"), {
      target: { value: "Maverique" },
    });
    expect(screen.getByTestId("stored").textContent).toBe('["Maverique"]');
    expect(screen.getByTestId("error").textContent).toBe("");
    expect(gendersFromDraft(draftFromGenders(["Maverique"]))).toEqual(["Maverique"]);
  });
});
