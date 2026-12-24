/**
 * Cherishly's side of the Open Dating standby-home contract (open-dating-protocol,
 * docs/STANDBY-HOME.md; reference client deploy/standby-service/app-client.mjs). Everything here runs
 * on Cherishly's server. The member's recovery key and password never go to the standby.
 */
import { P256Keypair } from "@atproto/crypto";
import type * as PlcModule from "@did-plc/lib";
import { plcDirectory } from "../_shared/lab.ts";

// Loaded when first needed: the library pulls in an HTTP client that asks the host for its name.
async function plcLibrary(): Promise<typeof PlcModule> {
  const module = await import("@did-plc/lib") as unknown as { default?: typeof PlcModule } & typeof PlcModule;
  return module.default ?? module;
}
const enc = new TextEncoder();
/** A copy with a plain ArrayBuffer behind it, as WebCrypto wants. */
const plain = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromB64u = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

export type Jwk = JsonWebKey & { kid?: string };
export type Sealed = { v: 1; aad: string; epk: Jwk; salt: string; iv: string; ct: string; tag: string };
export type StandbyService = { url: string; token: string };
export type StandbyStatus = {
  did: string; status: string; lastSyncedAt: number | null; lastCheckedAt?: number | null; keyInPlc?: boolean;
  copy?: { records: number; blobs: number; digest: string };
  primary?: { reachable: boolean; unreachableSince: number | null };
  /** Whether the standby has the member's email for a sign-in after a takeover. An older service does not say. */
  memberEmail?: boolean;
};

export class StandbyError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** A standby client ID is the URL a member's Space policy lists for it. */
export const isStandbyClient = (clientId: string): boolean => /\/v1\/standby\/client-metadata\.json$/.test(clientId);

export async function standbyCall<T = Record<string, unknown>>(svc: StandbyService, method: string, path: string, body?: unknown, ms = 20_000): Promise<T> {
  const response = await fetch(`${svc.url}/v1/standby${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(ms),
    headers: { authorization: `Bearer ${svc.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({})) as { error?: string; message?: string };
  if (!response.ok) throw new StandbyError(response.status, data.error ?? "", data.message ?? `Standby ${method} ${path} failed (${response.status})`);
  return data as T;
}

// ---- sealing: ECDH-ES on P-256 and AES-256-GCM, the standby's own format (seal.mjs) ----

const info = enc.encode("odp-standby-seal-v1");
async function deriveKey(secret: ArrayBuffer, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
const publicOnly = (jwk: Jwk): Jwk => ({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });

export async function newKeyPair(): Promise<{ publicJwk: Jwk; privateJwk: Jwk }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { publicJwk: publicOnly(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey) };
}

export async function seal(recipient: Jwk, plaintext: Uint8Array, aad: string): Promise<Sealed> {
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const peer = await crypto.subtle.importKey("jwk", publicOnly(recipient), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, ephemeral.privateKey, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad), tagLength: 128 },
    await deriveKey(secret, salt), plain(plaintext)));
  return { v: 1, aad, epk: publicOnly(await crypto.subtle.exportKey("jwk", ephemeral.publicKey)), salt: b64u(salt), iv: b64u(iv),
    ct: b64u(sealed.slice(0, -16)), tag: b64u(sealed.slice(-16)) };
}

export async function open(privateJwk: Jwk, sealed: Sealed, expectedAad: string): Promise<Uint8Array> {
  if (sealed?.v !== 1) throw new Error("Unknown sealed format");
  if (sealed.aad !== expectedAad) throw new Error("The sealed object was made for a different context");
  const mine = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const peer = await crypto.subtle.importKey("jwk", publicOnly(sealed.epk), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, mine, 256);
  const joined = new Uint8Array([...fromB64u(sealed.ct), ...fromB64u(sealed.tag)]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(sealed.iv), additionalData: enc.encode(sealed.aad), tagLength: 128 },
    await deriveKey(secret, fromB64u(sealed.salt)), joined));
}

// ---- the member's identity entry, edited with the member's recovery key ----

type PlcData = { rotationKeys: string[] } & Record<string, unknown>;

export async function plcData(did: string): Promise<PlcData> {
  const response = await fetch(`${plcDirectory()}/${did}/data`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`The identity directory could not be read (${response.status})`);
  return await response.json() as PlcData;
}

/** The identity directory is a third party: no request waits on it for long. */
const within = async <T>(work: Promise<T>, ms = 20_000): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The identity directory did not answer in time")), ms);
    })]);
  } finally { clearTimeout(timer); }
};

async function updatePlc(did: string, recovery: P256Keypair, edit: (data: PlcData) => PlcData): Promise<void> {
  await within(updatePlcNow(did, recovery, edit));
}

async function updatePlcNow(did: string, recovery: P256Keypair, edit: (data: PlcData) => PlcData): Promise<void> {
  const plc = await plcLibrary();
  const client = new plc.Client(plcDirectory());
  const last = await client.getLastOp(did);
  const update = ((data: PlcData) => edit(data)) as unknown as Parameters<typeof plc.createUpdateOp>[2];
  const op = await plc.createUpdateOp(last as never, recovery as never, update);
  await client.sendOperation(did, op);
}

/** Add the standby's key at the lowest rank (replacing keys on a switch). One slot stays free for a takeover. */
export async function addStandbyKey(did: string, recovery: P256Keypair, standbyKey: string, replace: string[] = []): Promise<void> {
  await updatePlc(did, recovery, (data) => {
    if (!data.rotationKeys.includes(recovery.did())) throw new Error("The recovery key is not a rotation key");
    const kept = data.rotationKeys.filter((key) => !replace.includes(key) && key !== standbyKey);
    if (kept.length + 1 > 4) throw new Error("The identity entry is full: one key slot must stay free for a takeover");
    return { ...data, rotationKeys: [...kept, standbyKey] };
  });
}

export async function removeKeys(did: string, recovery: P256Keypair, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const current = await plcData(did);
  if (!keys.some((key) => current.rotationKeys.includes(key))) return;
  await updatePlc(did, recovery, (data) => ({ ...data, rotationKeys: data.rotationKeys.filter((key) => !keys.includes(key)) }));
}

export const recoveryKeypair = (bytes: Uint8Array) => P256Keypair.import(bytes);

// ---- the contract's calls ----

export const standbyConfig = (svc: StandbyService) => standbyCall<{ clientId: string; standbyPds: string }>(svc, "GET", "/config");
export const beginEnrollment = (svc: StandbyService, body: { did: string; recoveryKey: string; deliveryKey: Jwk; sharedAppIds: string[]; memberEmail?: string }) =>
  standbyCall<{ rotationKey: string; standbyClientId: string; standbyPds: string }>(svc, "POST", "/enrollments/begin", body);
export const completeEnrollment = (svc: StandbyService, did: string) => standbyCall<StandbyStatus>(svc, "POST", `/enrollments/${did}/complete`, {});
export const enrollmentStatus = (svc: StandbyService, did: string) => standbyCall<StandbyStatus>(svc, "GET", `/enrollments/${did}`);
export const syncNow = (svc: StandbyService, did: string) => standbyCall<StandbyStatus>(svc, "POST", `/enrollments/${did}/sync`, {});
export const setSharedApps = (svc: StandbyService, did: string, sharedAppIds: string[]) =>
  standbyCall(svc, "PUT", `/enrollments/${did}/settings`, { sharedAppIds });
/** The address the member signs in with at the standby after a takeover; it replaces the one sent before. */
export const setMemberEmail = (svc: StandbyService, did: string, memberEmail: string) =>
  standbyCall<StandbyStatus>(svc, "PUT", `/enrollments/${did}/settings`, { memberEmail }, 5_000);
export const removeEnrollment = (svc: StandbyService, did: string) =>
  standbyCall<{ receipt: Record<string, unknown>; signature: string; kid: string }>(svc, "POST", `/enrollments/${did}/remove`, {});
export const putSealed = async (svc: StandbyService, did: string, name: string, recipient: Jwk, bytes: Uint8Array) =>
  standbyCall(svc, "PUT", `/enrollments/${did}/sealed/${name}`, { sealed: await seal(recipient, bytes, `${did}/${name}`) });
export const deleteSealed = (svc: StandbyService, did: string, name: string) => standbyCall(svc, "DELETE", `/enrollments/${did}/sealed/${name}`);
export const acknowledgeTakeover = (svc: StandbyService, did: string) => standbyCall(svc, "POST", `/enrollments/${did}/takeover/ack`, {});

export type Takeover = {
  handle: string; pds: string; credentials: { did: string; handle: string; password: string; pds: string };
  sealed: Record<string, Uint8Array>;
};
/** What a takeover produced: the new account's credentials (opened with the delivery key) and our sealed records. */
export async function fetchTakeover(svc: StandbyService, did: string, deliveryPrivate: Jwk, sealedKey?: Jwk): Promise<Takeover> {
  const result = await standbyCall<{ handle: string; pds: string; sealedCredentials: Sealed; sealed?: Record<string, Sealed> }>(svc, "GET", `/enrollments/${did}/takeover`);
  const credentials = JSON.parse(new TextDecoder().decode(await open(deliveryPrivate, result.sealedCredentials, did)));
  const sealed: Record<string, Uint8Array> = {};
  // A record that cannot be opened (a sealing key that was rotated, a name we never wrote) must not stop
  // the member getting their account back: it is left out.
  if (sealedKey) for (const [name, value] of Object.entries(result.sealed ?? {})) {
    try { sealed[name] = await open(sealedKey, value, `${did}/${name}`); }
    catch (error) { console.error(`A sealed record (${name}) could not be opened and was left out`, error); }
  }
  return { handle: result.handle, pds: result.pds, credentials, sealed };
}

/** The standby signs its deletion receipt; check it against the key the standby publishes. */
export async function verifyDeletionReceipt(proof: { receipt: Record<string, unknown>; signature: string; kid: string },
  expect: { standbyClientId: string; did: string; standbyPds?: string }): Promise<void> {
  const { receipt } = proof;
  if (receipt["did"] !== expect.did || (expect.standbyPds && receipt["standby"] !== expect.standbyPds))
    throw new Error("The deletion receipt is for a different identity or standby");
  const metadata = await (await fetch(expect.standbyClientId, { redirect: "error", signal: AbortSignal.timeout(10_000) })).json() as { jwks?: { keys: Jwk[] } };
  const jwk = metadata.jwks?.keys.find((key) => key.kid === proof.kid);
  if (!jwk) throw new Error("The receipt was not signed with a key the standby publishes");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromB64u(proof.signature), enc.encode(stable(receipt)));
  if (!ok) throw new Error("The deletion receipt signature is invalid");
}

/** Canonical JSON, as the standby writes it (common.mjs `stable`). */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
