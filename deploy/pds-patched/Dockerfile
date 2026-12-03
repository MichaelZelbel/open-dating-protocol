# The stock beta PDS (bluesky-social/pds, @atproto/pds 0.6.x, built 2026-11-30), pinned by digest. Its tags 0.4, 0.4.600 and latest name this digest.
FROM ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93
COPY patch-pds.mjs /tmp/patch-pds.mjs
RUN f=$(find /app/node_modules/.pnpm -path '*@atproto/pds/dist/client-attestation-verifier.js') \
 && test "$(echo "$f" | wc -l)" = 1 && node /tmp/patch-pds.mjs "$f" && rm /tmp/patch-pds.mjs && fgrep -c 'noCache: true' "$f"
