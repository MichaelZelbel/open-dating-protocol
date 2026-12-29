/**
 * A key for one purpose only, made from `ODP_MANAGED_ENCRYPTION_KEY` with HKDF under a label of its own.
 * So it needs no secret of its own, and what it seals or signs can never be taken for a member's stored
 * password, which the encryption key itself protects.
 */
export async function derivedKey(
  label: string,
  algorithm: AesKeyGenParams | HmacKeyGenParams,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const raw = Deno.env.get("ODP_MANAGED_ENCRYPTION_KEY");
  const secret = raw ? Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)) : null;
  if (secret?.length !== 32) throw new Error("Managed identity encryption key is unavailable");
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(label),
    },
    base,
    algorithm,
    false,
    usages,
  );
}

export const b64url = (value: Uint8Array): string =>
  btoa(String.fromCharCode(...value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const fromB64url = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
