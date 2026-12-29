// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  signInWithOAuth: vi.fn(),
  signUp: vi.fn(),
  resend: vi.fn(),
  breached: vi.fn(),
  more: [] as Array<(p: { next: string }) => React.ReactNode>,
  extra: {} as Record<string, string>,
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: {
      signInWithOtp: mocks.signInWithOtp,
      verifyOtp: mocks.verifyOtp,
      signInWithOAuth: mocks.signInWithOAuth,
      signUp: mocks.signUp,
      resend: mocks.resend,
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
// The buttons parts add (Continue with Telegram) are their own tests; here they are stand-ins.
vi.mock("@/extensions/registry", () => ({
  signInButtons: () => mocks.more,
  signUpData: () => mocks.extra,
}));
// The breach list is asked through the server; its own tests are in src/lib/password.test.ts.
vi.mock("@/lib/password", async (orig) => ({
  ...(await orig<typeof import("@/lib/password")>()),
  passwordBreached: (pw: string) => mocks.breached(pw),
}));

import { ProviderButtons, SignInForm, SignInWithCode, SignUpForm } from "./AccountForms";
import { nextFromSegment } from "@/lib/auth-next";

beforeEach(() => {
  (window as unknown as { __APP_SETTINGS__: unknown }).__APP_SETTINGS__ = {
    name: "Cherishly",
    mailFrom: "",
    turnstileSiteKey: "",
    signInProviders: ["discord", "google"],
  };
  vi.useFakeTimers();
  mocks.signInWithOtp.mockResolvedValue({ error: null });
  mocks.breached.mockResolvedValue(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const birth = (day: string, month: string, year: string) => {
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: day } });
  fireEvent.change(screen.getByLabelText("Month"), { target: { value: month } });
  fireEvent.change(screen.getByLabelText("Year"), { target: { value: year } });
};

const click = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

async function askForCode(email = "pat@example.com") {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  await click("Email me a code");
}

describe("the code form", () => {
  it("names a bad address before sending anything", async () => {
    render(<SignInWithCode onDone={vi.fn()} />);
    await askForCode("nope");
    expect(screen.getByRole("alert").textContent).toBe("Enter your email address.");
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });

  it("signs in with the code, spaces and all, and then calls onDone", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null });
    const onDone = vi.fn();
    render(<SignInWithCode onDone={onDone} />);
    await askForCode();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "123 456" } });
    await click("Sign in");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      token: "123456",
      type: "email",
    });
    expect(onDone).toHaveBeenCalled();
  });

  it("shows one sentence for a wrong code and keeps the form", async () => {
    mocks.verifyOtp.mockResolvedValue({
      error: { status: 403, code: "otp_expired", message: "x" },
    });
    const onDone = vi.fn();
    render(<SignInWithCode onDone={onDone} />);
    await askForCode();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "000000" } });
    await click("Sign in");
    expect(screen.getByRole("alert").textContent).toBe("That code is wrong or has expired.");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("allows a new code only after 60 seconds, and says so as plain text, not as a dead button", async () => {
    render(<SignInWithCode onDone={vi.fn()} />);
    await askForCode();
    const resend = () => screen.queryByRole("button", { name: /Send a new code/ }) as HTMLButtonElement | null;
    expect(resend()).toBeNull();
    expect(screen.getByText("You can ask for a new code in 60 s.")).toBeTruthy();
    const seconds = async (n: number) => {
      for (let i = 0; i < n; i++)
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    };
    await seconds(59);
    expect(resend()).toBeNull();
    await seconds(1);
    expect(resend()?.disabled).toBe(false);
    await click("Send a new code");
    expect(mocks.signInWithOtp).toHaveBeenCalledTimes(2);
    expect(resend()).toBeNull();
  });
});

describe("a mistyped address", () => {
  const seconds = async (n: number) => {
    for (let i = 0; i < n; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  };
  const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

  it("on the code form leads back to the address, ready to be corrected", async () => {
    render(<SignInWithCode onDone={vi.fn()} />);
    await askForCode("pat@exmaple.com");
    expect(document.querySelector(".pl-sent-to")!.textContent).toBe(
      "Sent to pat@exmaple.com. Wrong address? Change it",
    );
    await click("Change it");
    await seconds(1);
    expect(box("Email").value).toBe("pat@exmaple.com");
    expect(document.activeElement).toBe(box("Email"));
    // the new address waits for nothing
    await askForCode("pat@example.com");
    expect(mocks.signInWithOtp).toHaveBeenCalledTimes(2);
  });

  it("after signing up leads back to everything that was filled in", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    render(<SignUpForm submitLabel="Create my account" />);
    fireEvent.change(box("Email"), { target: { value: "kt@exmaple.com" } });
    fireEvent.change(box("Password"), { target: { value: "four words in a row" } });
    fireEvent.change(box("First name"), { target: { value: "Kira" } });
    birth("14", "3", "1996");
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Create my account");
    await click("Change it");
    expect(box("Email").value).toBe("kt@exmaple.com");
    expect(box("First name").value).toBe("Kira");
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  });

  it("the link can be sent again, and once more after a minute", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    mocks.resend.mockResolvedValue({ error: null });
    render(<SignUpForm submitLabel="Create my account" />);
    fireEvent.change(box("Email"), { target: { value: "kt@example.com" } });
    fireEvent.change(box("Password"), { target: { value: "four words in a row" } });
    fireEvent.change(box("First name"), { target: { value: "Kira" } });
    birth("14", "3", "1996");
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Create my account");
    const again = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Send the link again" });
    await click("Send the link again");
    expect(screen.getByText("Sent again. In a minute you can ask for one more.")).toBeTruthy();
    expect(again().disabled).toBe(true);
    await seconds(60);
    expect(again().disabled).toBe(false);
    await click("Send the link again");
    expect(mocks.resend).toHaveBeenCalledTimes(2);
  });
});

describe("the sign-in form", () => {
  it("starts with the emailed code for everyone, and the password is one tap away", async () => {
    render(<SignInForm onDone={vi.fn()} />);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.getByRole("button", { name: "Email me a code" })).toBeTruthy();
    expect(screen.getByText("We email you a six-digit code. No password needed.")).toBeTruthy();
    await click("Sign in with a password instead");
    expect(screen.getByLabelText("Password")).toBeTruthy();
    // the password form keeps its reset, and a way back to the code
    expect(screen.getByText("Set a new password")).toBeTruthy();
    await click("Email me a code instead");
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("signs in with a password from the form one tap away", async () => {
    render(<SignInForm onDone={vi.fn()} />);
    await click("Sign in with a password instead");
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("can still open on the password where a caller asks", () => {
    render(<SignInForm onDone={vi.fn()} startWithCode={false} />);
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("offers only the code, and no way back to a password, when a fresh sign-in is needed", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null });
    const onDone = vi.fn();
    render(<SignInForm onDone={onDone} codeOnly />);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in with a password instead" })).toBeNull();
    await askForCode();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "123456" } });
    await click("Sign in");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      token: "123456",
      type: "email",
    });
    expect(onDone).toHaveBeenCalled();
  });
});

describe("provider buttons", () => {
  it("follow the setting's order, and nothing shows when it is empty", () => {
    const view = render(<ProviderButtons next="/likes" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Continue with Discord",
      "Continue with Google",
    ]);
    cleanup();
    (
      window as unknown as { __APP_SETTINGS__: { signInProviders: string[] } }
    ).__APP_SETTINGS__.signInProviders = [];
    view.unmount();
    const empty = render(<ProviderButtons next="/likes" />);
    expect(empty.container.textContent).toBe("");
  });

  it("starts the provider with a return to /signin on this origin", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ error: null });
    render(<ProviderButtons next="/likes?a=1" />);
    fireEvent.click(screen.getByRole("button", { name: /Google/ }));
    await vi.waitFor(() => expect(mocks.signInWithOAuth).toHaveBeenCalled());
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/signin?next=%2Flikes%3Fa%3D1` },
    });
  });

  it("shows the buttons a part adds after the providers, and alone when there are none", () => {
    mocks.more = [({ next }) => <button type="button">More {next}</button>];
    const view = render(<ProviderButtons next="/likes" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Continue with Discord",
      "Continue with Google",
      "More /likes",
    ]);
    view.unmount();
    (
      window as unknown as { __APP_SETTINGS__: { signInProviders: string[] } }
    ).__APP_SETTINGS__.signInProviders = [];
    render(<ProviderButtons next="/likes" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["More /likes"]);
    mocks.more = [];
  });

  it("says one sentence when the provider cannot be reached", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ error: { message: "boom" } });
    render(<ProviderButtons next="/browse" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Discord/ }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "We could not reach Discord just now. Try again, or use your email.",
    );
  });
});

describe("signing up from a Together Test result", () => {
  const KEEP = "/together/r#2a1b&keep=2a1bc&roles=leader";
  const nextOf = (call: unknown) => {
    const to = new URL(
      String((call as { options: { emailRedirectTo: string } }).options.emailRedirectTo),
    );
    return nextFromSegment(to.pathname.replace(/^\/auth\/confirm\/?/, ""));
  };

  it("sends a confirmation link that leads back to the result, also when sent again", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    mocks.resend.mockResolvedValue({ error: null });
    render(<SignUpForm submitLabel="Create my account" next={KEEP} />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "kt@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "four words in a row" },
    });
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Kira" } });
    birth("14", "3", "1996");
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Create my account");
    expect(nextOf(mocks.signUp.mock.calls[0]?.[0])).toBe(KEEP);
    await click("Send the link again");
    expect(nextOf(mocks.resend.mock.calls[0]?.[0])).toBe(KEEP);
  });
});

describe("the password a new account sets", () => {
  const fillAllBut = (password: string) => {
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "kt@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Kira" } });
    birth("14", "3", "1996");
    fireEvent.click(screen.getByRole("checkbox"));
  };
  const meter = () => document.querySelector(".pl-pw-meter")!.getAttribute("data-level");

  it("says the rule under the field, and the bar goes grey, amber, green", () => {
    render(<SignUpForm submitLabel="Create my account" />);
    expect(
      screen.getByText("At least 12 characters. A few words in a row work well."),
    ).toBeTruthy();
    expect(meter()).toBe("empty");
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "eleven char" } });
    expect(meter()).toBe("short");
    expect(screen.getByText("1 more character.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "twelve chars" } });
    expect(meter()).toBe("ok");
  });

  it("refuses 11 characters before anything is sent", async () => {
    render(<SignUpForm submitLabel="Create my account" />);
    fillAllBut("eleven char");
    await click("Create my account");
    expect(screen.getByRole("alert").textContent).toBe(
      "The password needs at least 12 characters.",
    );
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it("refuses a password from a breach list, and sends a good one", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    mocks.breached.mockImplementation(async (pw: string) => pw === "password1234");
    render(<SignUpForm submitLabel="Create my account" />);
    fillAllBut("password1234");
    await click("Create my account");
    expect(screen.getByRole("alert").textContent).toMatch(/leaked in data breaches/);
    expect(mocks.signUp).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "kettle river purple" },
    });
    await click("Create my account");
    expect(mocks.signUp.mock.calls[0]?.[0].password).toBe("kettle river purple");
  });

  it("marks a breached password on the bar once typing stops", async () => {
    mocks.breached.mockResolvedValue(true);
    render(<SignUpForm submitLabel="Create my account" />);
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1234" } });
    expect(meter()).toBe("ok");
    await act(async () => void (await vi.advanceTimersByTimeAsync(700)));
    expect(meter()).toBe("short");
    expect(screen.getByText("Found in a data breach. Choose another one.")).toBeTruthy();
  });

  it("the eye shows and hides what was typed", () => {
    render(<SignUpForm submitLabel="Create my account" />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    const eye = screen.getByRole("button", { name: "Show password" });
    expect(input.type).toBe("password");
    fireEvent.click(eye);
    expect(input.type).toBe("text");
    expect(eye.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(eye);
    expect(input.type).toBe("password");
  });
});

describe("the date of birth a new account gives", () => {
  beforeEach(() => localStorage.clear());
  const fill = () => {
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "kt@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "four words in a row" },
    });
    fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Kira" } });
    fireEvent.click(screen.getByRole("checkbox"));
  };

  it("asks Day, Month and Year and names no age limit anywhere on the form", () => {
    const view = render(<SignUpForm submitLabel="Create my account" />);
    expect(screen.getByRole("group", { name: "Date of birth" })).toBeTruthy();
    for (const label of ["Day", "Month", "Year"])
      expect((screen.getByLabelText(label) as HTMLInputElement).inputMode).toBe("numeric");
    expect(view.container.textContent).not.toMatch(/18|older|adult/i);
  });

  it("sends the date, never an age", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    render(<SignUpForm submitLabel="Create my account" />);
    fill();
    birth("4", "11", "1990");
    await click("Create my account");
    const data = mocks.signUp.mock.calls[0]?.[0].options.data;
    expect(data.birth_date).toBe("1990-11-04");
    expect(data).not.toHaveProperty("age");
    expect(data).not.toHaveProperty("adult");
  });

  it("records what a part adds (an affiliate's link) next to the answers, and the form's own data wins", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    mocks.extra = { via: "kira", via_way: "link", invite_code: "from-part" };
    render(<SignUpForm submitLabel="Create my account" extraData={{ invite_code: "f1" }} />);
    fill();
    birth("4", "11", "1990");
    await click("Create my account");
    const data = mocks.signUp.mock.calls[0]?.[0].options.data;
    expect(data).toMatchObject({ via: "kira", via_way: "link", invite_code: "f1" });
    mocks.extra = {};
  });

  it("names a date that does not exist", async () => {
    render(<SignUpForm submitLabel="Create my account" />);
    fill();
    birth("30", "2", "1996");
    await click("Create my account");
    expect(screen.getByRole("alert").textContent).toBe("Check your date of birth.");
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it("refuses under 18 with one plain sentence, and this browser does not get the form again", async () => {
    const view = render(<SignUpForm submitLabel="Create my account" />);
    fill();
    birth("1", "1", String(new Date().getFullYear() - 16));
    await click("Create my account");
    expect(screen.getByRole("status").textContent).toMatch(
      /^Sorry, Cherishly is only for adults\./,
    );
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(mocks.signUp).not.toHaveBeenCalled();
    view.unmount();
    // the back button, a reload or another sign-up page: the same answer
    render(<SignUpForm submitLabel="Create my account" />);
    await act(async () => {});
    expect(screen.getByRole("status").textContent).toMatch(/only for adults/);
    expect(screen.queryByLabelText("Email")).toBeNull();
  });
});
