import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoProvider } from "./demo";

let path = "/";
let onAuth: ((event: string) => void) | null = null;
const loadStreet = vi.fn(() => new Promise<never>(() => {}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: path } }),
}));
vi.mock("@/lib/cherishly/api", () => ({
  loadStreet: () => loadStreet(),
  finishWizard: vi.fn(),
  invalidateSpaceIndex: vi.fn(),
  pendingInvite: vi.fn(),
  runAction: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: {
      onAuthStateChange: (cb: (event: string) => void) => {
        onAuth = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  }),
}));
vi.mock("@/lib/open-dating/bridge", () => ({ syncPortableFromState: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  loadStreet.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("the street behind every page", () => {
  it("loads on an ordinary page", () => {
    path = "/";
    render(<DemoProvider>page</DemoProvider>);
    expect(loadStreet).toHaveBeenCalledTimes(1);
  });
});
