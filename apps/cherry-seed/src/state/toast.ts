import { createContext } from "react";

/** `short` goes away by itself; `stays` is for an error or something to do, until it is closed. */
export type NoticeKind = "short" | "stays";
export type Toast = { id: number; text: string; kind: NoticeKind };

/** How long a short notice shows: about ten letters a second, and never less than 4.2 seconds. */
export const noticeTime = (text: string) => Math.max(4200, text.length * 100);

/** The notices that show right now (`notify` in demo.tsx). `ToastLine` shows them. */
export const ToastContext = createContext<{ toasts: Toast[]; close: (id: number) => void }>({
  toasts: [],
  close: () => {},
});
