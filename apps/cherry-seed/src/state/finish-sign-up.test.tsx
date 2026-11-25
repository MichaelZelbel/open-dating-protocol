// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoState } from "@/protocol/demo-data";
import { DemoProvider, useFinishSignUp, type Me } from "./demo";

let href = "/";
const navigate = vi.fn();
const loadStreet = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useRouterState: ({
    select,
  }: {
    select: (s: { location: { pathname: string; href: string } }) => string;
  }) => select({ location: { pathname: href.split(/[?#]/)[0] ?? "", href } }),
}));
vi.mock("@/lib/cherishly/api", () => ({
  loadStreet: () => loadStreet(),
  finishWizard: vi.fn(),
  invalidateSpaceIndex: vi.fn(),
  pendingInvite: () => Promise.resolve(null),
  runAction: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
  }),
}));
vi.mock("@/lib/open-dating/bridge", () => ({ syncPortableFromState: vi.fn() }));

const me = (finished: boolean): Me => ({
  person_id: "p_1",
  name: "",
  email: "a@b.co",
  age: 0,
  finished,
  household_id: null,
  has_assistant_key: false,
  email_notifications: true,
  unread: 0,
});

function Probe() {
  useFinishSignUp();
  return null;
}

async function visit(path: string, who: Me | null) {
  href = path;
  loadStreet.mockResolvedValue({ ok: true, state: createDemoState(new Date()), me: who });
  render(
    <DemoProvider>
      <Probe />
    </DemoProvider>,
  );
  await act(async () => {});
}

afterEach(() => {
  cleanup();
  navigate.mockClear();
});

describe("finishing sign-up from every page", () => {
  it.each(["/", "/browse", "/account", "/likes", "/chats/c_1", "/signin?next=%2Fbrowse"])(
    "sends an unfinished person from %s to /welcome",
    async (path) => {
      await visit(path, me(false));
      expect(navigate).toHaveBeenCalledWith({
        to: "/welcome",
        search: { next: path },
        replace: true,
      });
    },
  );

  it.each(["/welcome", "/terms", "/privacy", "/impressum", "/cookies?x=1"])(
    "leaves %s alone",
    async (path) => {
      await visit(path, me(false));
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("does nothing for a finished person or a signed-out visitor", async () => {
    await visit("/browse", me(true));
    cleanup();
    await visit("/browse", null);
    expect(navigate).not.toHaveBeenCalled();
  });
});
