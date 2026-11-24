import { P256Keypair } from "@atproto/crypto";
import { createSpaceSigHeaders, encapsulate, formatMacRequest, RECORD_MAC_PROFILE, verifyRecordMac } from "@atproto/space";
import type { SpaceConfig, SpaceTransport, RecordValue } from "./space";
import { validateDatingRecord, validateListingTarget } from "./schema";

type DidDoc = {
  verificationMethod?: { id: string; publicKeyMultibase?: string }[];
  service?: { id: string; type: string; serviceEndpoint: string }[];
};
type Session = { did: string; fetchHandler: SpaceTransport };

export function requireRecordIdentity(record: { uri?: string; cid?: string }, expectedUri: string): void {
  if (!record.uri || !record.cid || record.uri !== expectedUri)
    throw new Error("Space record is missing proof or belongs to another account");
}

async function json<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string; message?: string };
  if (!response.ok) throw new Error(`${body.error ?? "SpaceRequestFailed"}: ${body.message ?? response.status}`);
  return body;
}

export class SpaceReader {
  private constructor(
    public config: SpaceConfig,
    private credential: string,
    private keypair: P256Keypair,
    private plcUrl: string,
    private hostOverrides: Record<string, string>,
  ) {}

  static async authorize(config: SpaceConfig, session: Session, plcUrl = "https://plc.directory", hostOverrides: Record<string, string> = {}): Promise<SpaceReader> {
    const authorityDid = config.spaceUri.slice(5).split("/")[0];
    if (!authorityDid?.startsWith("did:")) throw new Error("Invalid Space authority");
    const q = new URLSearchParams({ space: config.spaceUri });
    const delegated = await json<{ token: string }>(await session.fetchHandler(`/xrpc/com.atproto.space.getDelegationToken?${q}`));
    const keypair = await P256Keypair.create();
    const grant = await json<{ credential: string }>(await fetch(`${config.pdsUrl}/xrpc/com.atproto.space.authorizeSpaceSync`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space: config.spaceUri, credentialKey: keypair.did(), delegationToken: delegated.token }),
    }));
    return new SpaceReader(config, grant.credential, keypair, plcUrl, hostOverrides);
  }

  private get authorityDid(): string {
    return this.config.spaceUri.slice(5).split("/")[0] ?? "";
  }

  private async headers(audience: string): Promise<Record<string, string>> {
    return (await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${this.credential}`,
      audience: audience as Parameters<typeof createSpaceSigHeaders>[0]["audience"],
      keypair: this.keypair,
    })).headers;
  }

  private async didDoc(did: string): Promise<DidDoc> {
    let url: string;
    if (did.startsWith("did:plc:")) url = `${this.plcUrl}/${did}`;
    else if (did.startsWith("did:web:")) {
      const name = did.slice(8).split(":").map(decodeURIComponent);
      url = `https://${name[0]}/${name.length > 1 ? `${name.slice(1).join("/")}/did.json` : ".well-known/did.json"}`;
    } else throw new Error("Unsupported DID method for Space reader");
    return await json<DidDoc>(await fetch(url));
  }

  private async repoHost(did: string): Promise<{ url: string; kem: string }> {
    const doc = await this.didDoc(did);
    const key = doc.verificationMethod?.find((item) => item.id.endsWith("#atproto_kem"))?.publicKeyMultibase;
    if (!key) throw new Error("The account has no Space media key");
    const endpoint = doc.service?.find((item) => item.id.endsWith("#atproto_pds"))?.serviceEndpoint;
    const url = this.hostOverrides[did] ?? (this.plcUrl.startsWith("http://127.0.0.1:") ? this.config.pdsUrl : endpoint);
    if (!url || !url.startsWith("https://") && !url.startsWith("http://127.0.0.1:"))
      throw new Error("The account has no secure PDS endpoint");
    return { url: url.replace(/\/$/, ""), kem: `did:key:${key}` };
  }

  async listWriters(): Promise<string[]> {
    const writers: string[] = [];
    let cursor: string | undefined;
    do {
      const q = new URLSearchParams({ space: this.config.spaceUri, limit: "100", ...(cursor ? { cursor } : {}) });
      const page = await json<{ repos: { repo: string }[]; cursor?: string }>(await fetch(
        `${this.config.pdsUrl}/xrpc/com.atproto.space.listWriters?${q}`,
        { headers: await this.headers(this.authorityDid) },
      ));
      writers.push(...page.repos.map((item) => item.repo));
      if (writers.length > 10000) throw new Error("Space is too large for browser browsing");
      cursor = page.cursor;
    } while (cursor);
    return writers;
  }

  async getRecord(did: string, collection: string, rkey = "self"): Promise<RecordValue | null> {
    const host = await this.repoHost(did);
    const encapsulation = await encapsulate(host.kem as Parameters<typeof encapsulate>[0]);
    const headers = await this.headers(did);
    headers["accept-signature"] = formatMacRequest(RECORD_MAC_PROFILE, encapsulation.keyShare);
    const q = new URLSearchParams({ space: this.config.spaceUri, repo: did, collection, rkey });
    const response = await fetch(`${host.url}/xrpc/com.atproto.space.getRecord?${q}`, { headers });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
      if (body.error === "RecordNotFound") return null;
      throw new Error(`${body.error ?? "SpaceReadFailed"}: ${body.message ?? response.status}`);
    }
    const record = await response.json() as { uri?: string; cid?: string; value: RecordValue };
    const expectedUri = `${this.config.spaceUri}/${did}/${collection}/${rkey}`;
    requireRecordIdentity(record, expectedUri);
    verifyRecordMac(record.uri as Parameters<typeof verifyRecordMac>[0], record.cid as unknown as Parameters<typeof verifyRecordMac>[1], {
      ...encapsulation, headers: response.headers,
    });
    validateDatingRecord(collection, record.value);
    if (collection === "com.opendatingprotocol.listing")
      validateListingTarget(record.value, `${this.config.spaceUri}/${did}/com.opendatingprotocol.profile/self`);
    return record.value;
  }

  async listRecords(did: string, collection: string): Promise<{ rkey: string; value: RecordValue }[]> {
    const host = await this.repoHost(did);
    const records: { rkey: string; value: RecordValue }[] = [];
    let cursor: string | undefined;
    do {
      const q = new URLSearchParams({ space: this.config.spaceUri, repo: did, collection, limit: "100", ...(cursor ? { cursor } : {}) });
      const page = await json<{ records: { rkey: string; value: RecordValue }[]; cursor?: string }>(await fetch(
        `${host.url}/xrpc/com.atproto.space.listRecords?${q}`,
        { headers: await this.headers(did) },
      ));
      for (const record of page.records) {
        validateDatingRecord(collection, record.value);
        if (collection === "com.opendatingprotocol.listing")
          validateListingTarget(record.value, `${this.config.spaceUri}/${did}/com.opendatingprotocol.profile/self`);
      }
      records.push(...page.records);
      if (records.length > 1000) throw new Error("Too many listings for one account");
      cursor = page.cursor;
    } while (cursor);
    return records;
  }

  async getBlob(did: string, cid: string): Promise<Blob> {
    const host = await this.repoHost(did);
    const q = new URLSearchParams({ space: this.config.spaceUri, repo: did, cid });
    const response = await fetch(`${host.url}/xrpc/com.atproto.space.getBlob?${q}`, { headers: await this.headers(did) });
    if (!response.ok) throw new Error(`Space media unavailable (${response.status})`);
    return await response.blob();
  }
}
