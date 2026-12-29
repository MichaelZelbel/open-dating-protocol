// What an AT Protocol account's permanent id (DID) says about it: its document, and the server that keeps
// it. For every function that has to find an account's home.
import {
  assertPublicDns,
  fetchCheckedJson,
  labMode,
  plcDirectory,
  readJsonLimited,
  safeRemoteBase,
} from "../odp-bind/security.ts";

export type DidDocument = {
  id?: string;
  /** the account's names, as "at://name"; the account wrote them itself, so they prove nothing */
  alsoKnownAs?: string[];
  service?: { id: string; type?: string; serviceEndpoint: string }[];
  verificationMethod?: { id: string; type?: string; publicKeyMultibase?: string }[];
};

/** The DID document of an account: from the directory (did:plc) or its own host (did:web). */
export async function didDocument(did: string): Promise<DidDocument> {
  let didUrl: string;
  if (did.startsWith("did:plc:")) didUrl = `${plcDirectory()}/${did}`;
  else if (did.startsWith("did:web:")) {
    const parts = did.slice(8).split(":").map(decodeURIComponent);
    const base = safeRemoteBase(`https://${parts[0]}/`);
    if (
      parts
        .slice(1)
        .some((part) => !/^[a-zA-Z0-9._-]+$/.test(part) || part === "." || part === "..")
    )
      throw new Error("Unsafe did:web path");
    didUrl = `${base.origin}/${parts.length > 1 ? `${parts.slice(1).join("/")}/did.json` : ".well-known/did.json"}`;
  } else throw new Error("Unsupported AT account DID");
  let response: Response;
  if (did.startsWith("did:web:") && !labMode()) {
    response = await fetchCheckedJson(new URL(didUrl));
  } else {
    await assertPublicDns(new URL(didUrl).hostname);
    response = await fetch(didUrl, { redirect: "error", signal: AbortSignal.timeout(8000) });
  }
  if (!response.ok) throw new Error("AT account DID document unavailable");
  const doc = await readJsonLimited<DidDocument>(response);
  if (doc.id !== did) throw new Error("AT DID document identity mismatch");
  return doc;
}

/** The server that keeps the account's data (its PDS), as its DID document names it. */
export async function repoHost(did: string): Promise<string> {
  const doc = await didDocument(did);
  const endpoint = doc.service?.find(
    (item) =>
      (item.id === "#atproto_pds" || item.id === `${did}#atproto_pds`) &&
      item.type === "AtprotoPersonalDataServer",
  )?.serviceEndpoint;
  if (!endpoint) throw new Error("AT account has no secure PDS endpoint");
  const base = safeRemoteBase(endpoint);
  await assertPublicDns(base.hostname);
  return base.origin;
}
