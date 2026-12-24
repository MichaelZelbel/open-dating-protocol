import { createContext } from "react";

export type Toast = { id: number; text: string };

/** The short notice that shows right now (`notify` in demo.tsx), or null. `ToastLine` shows it. */
export const ToastContext = createContext<Toast | null>(null);
