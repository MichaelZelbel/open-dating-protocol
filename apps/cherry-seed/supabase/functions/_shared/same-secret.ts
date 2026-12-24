// Comparing a key a caller sent with the one a function expects. Every function that checks a shared
// key (the service role, a webhook token, a home's token) uses this, never `===`.

const digest = async (value: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

/**
 * True when `given` is the secret `expected`, compared in constant time: both are hashed first, so
 * neither their contents nor their lengths show in how long the answer takes. An empty or missing
 * value on either side never matches, so a setting that is not set can never let a caller in.
 */
export async function sameSecret(
  given: string | null | undefined,
  expected: string | null | undefined,
): Promise<boolean> {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected)
    return false;
  const [p, q] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i]! ^ q[i]!;
  return diff === 0;
}

/**
 * True when `given` is one of the `expected` secrets. Each one that is set is compared, all of them
 * every time; the ones that are not set are skipped, and none set means no match.
 */
export async function oneOfSecrets(
  given: string | null | undefined,
  expected: (string | null | undefined)[],
): Promise<boolean> {
  const results = await Promise.all(expected.map((value) => sameSecret(given, value)));
  return results.some(Boolean);
}
