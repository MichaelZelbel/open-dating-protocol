import { zipSync, strToU8 } from "fflate";
import { accountShut } from "./own-account";
import { LISTING_COLLECTION, PROFILE_COLLECTION, type DatingSpace, type RecordValue } from "./space";

type BlobEntry = { cid: string; mimeType: string; paths: string[]; file: string };
function collectBlobs(value: unknown, path: string, found: Map<string, BlobEntry>, depth = 0): void {
  if (!value || typeof value !== "object" || depth > 32) return;
  const record = value as RecordValue;
  const ref = record["ref"] as RecordValue | undefined;
  const cid = ref?.["$link"];
  if (typeof cid === "string" && typeof record["mimeType"] === "string") {
    const existing = found.get(cid);
    if (existing) existing.paths.push(path);
    else found.set(cid, { cid, mimeType: record["mimeType"], paths: [path], file: `blobs/${cid}` });
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (Array.isArray(child)) child.forEach((item, index) => collectBlobs(item, `${path}.${key}[${index}]`, found, depth + 1));
    else collectBlobs(child, `${path}.${key}`, found, depth + 1);
  }
}

export async function buildSpaceBackup(space: DatingSpace, did: string): Promise<Uint8Array> {
  const profile = await space.getProfile(did);
  const listings = await space.listRecords(did, LISTING_COLLECTION);
  if (!profile) throw new Error("You have no saved profile to download yet.");
  const blobs = new Map<string, BlobEntry>();
  collectBlobs(profile, "profile", blobs);
  listings.forEach((entry, index) => collectBlobs(entry.value, `listings[${index}]`, blobs));
  const files: Record<string, Uint8Array> = {
    "profile.json": strToU8(JSON.stringify({ collection: PROFILE_COLLECTION, rkey: "self", value: profile }, null, 2)),
    "listings.json": strToU8(JSON.stringify(listings.map((item) => ({ collection: LISTING_COLLECTION, ...item })), null, 2)),
    "README.txt": strToU8("Open Dating Protocol profile export. Keep this archive private. Import on another compatible Space host requires identity migration and Space admission; this archive has not been tested as a full host recovery.\n"),
    "manifest.json": strToU8(JSON.stringify({ did, space: space.config.spaceUri,
      exportedAt: new Date().toISOString(), blobs: [...blobs.values()] }, null, 2)),
  };
  for (const item of blobs.values()) {
    files[item.file] = new Uint8Array(await (await space.getBlob(did, item.cid)).arrayBuffer());
  }
  return zipSync(files, { level: 0 });
}

export async function downloadSpaceBackup(): Promise<void> {
  const { restoreSpace } = await import("./auth");
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your profile is unavailable right now. Try again."));
  const archive = new Blob([await buildSpaceBackup(connection.space, connection.did) as BlobPart], { type: "application/zip" });
  const url = URL.createObjectURL(archive);
  const link = document.createElement("a");
  link.href = url; link.download = "open-dating-profile-backup.zip"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
