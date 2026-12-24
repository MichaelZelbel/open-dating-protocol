import { isValidDid, isValidRecordKey } from "@atproto/syntax";

export const SPACE_TYPE = "com.opendatingprotocol.datingSpace";

export function spaceAddress(uri: string): { authority: string; skey: string } {
  const [scheme, authority, type, skey, ...rest] = uri.split("/");
  if (
    scheme !== "at:space" ||
    type !== SPACE_TYPE ||
    rest.length ||
    /\s/.test(uri) ||
    !isValidDid(authority) ||
    !isValidRecordKey(skey)
  )
    throw new Error("Invalid Open Dating Protocol Space URI");
  return { authority, skey };
}

export function configuredSpaceUri(value: string): string {
  const uri = value.replace(/^at:\/\/([^/]+)\/space\//, "at:space/$1/");
  spaceAddress(uri);
  return uri;
}

export function matchesListingTarget(pointer: unknown, expected: string): boolean {
  return (
    typeof pointer === "string" &&
    pointer.replace(/^at:\/\/([^/]+)\/space\//, "at:space/$1/") === expected
  );
}
