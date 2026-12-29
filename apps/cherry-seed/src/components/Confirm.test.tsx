// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Confirm } from "./Confirm";
import { openerProps } from "./confirm-focus";

afterEach(cleanup);

function Page({ keepOpener = false }: { keepOpener?: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <div>
      {asking && !keepOpener ? null : (
        <button type="button" {...openerProps("withdraw")} onClick={() => setAsking(true)}>
          Withdraw like
        </button>
      )}
      {asking ? (
        <Confirm
          openerKey="withdraw"
          question="Withdraw this like?"
          yes="Yes, withdraw"
          no="Keep it"
          onYes={() => setAsking(false)}
          onNo={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}

describe("a question that needs a yes", () => {
  it("moves focus to the question, and back to the button that opened it", () => {
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Withdraw like" });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByText("Withdraw this like?"));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Withdraw like" }));
  });

  it("closes on Escape and gives focus back", () => {
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Withdraw like" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByText("Withdraw this like?"), { key: "Escape" });
    expect(screen.queryByText("Withdraw this like?")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Withdraw like" }));
  });

  it("is announced as a group with the question as its name", () => {
    render(<Page keepOpener />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw like" }));
    expect(screen.getByRole("group", { name: "Withdraw this like?" })).toBeTruthy();
  });
});
