let known: Promise<string> | null = null;

/** The id this site is registered under at the homes (`ODP_APP_ID`), as the server reports it. */
export function fetchAppId(): Promise<string> {
  known ??= fetch("/odp-app.json")
    .then(async (response) => {
      const body = (await response.json()) as { appId?: unknown };
      if (!response.ok || typeof body.appId !== "string" || !body.appId) throw new Error("The app id is unavailable");
      return body.appId;
    })
    .catch((error: unknown) => {
      known = null;
      throw error;
    });
  return known;
}
