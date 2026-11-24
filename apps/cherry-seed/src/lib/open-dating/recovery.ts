import { db } from "@/lib/cherishly/client";

/** Give the member the credentials for using their portable identity outside Cherishly. */
export async function downloadManagedRecovery(): Promise<void> {
  const { data, error } = await db().functions.invoke("odp-managed", { body: { operation: "export" } });
  if (error || !data?.did || !data?.recoveryKey || !data?.password)
    throw new Error("Your account recovery file could not be prepared. Try again.");
  const blob = new Blob([JSON.stringify({ type: "Cherishly portable account recovery", ...data }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "cherishly-portable-account.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
