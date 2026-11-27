FROM ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741
USER root
COPY patch-pds.mjs /tmp/patch-pds.mjs
RUN f=$(find /app/services/pds/node_modules/.pnpm -path '*@atproto/pds/dist/client-attestation-verifier.js') \
 && test "$(echo "$f" | wc -l)" = 1 && node /tmp/patch-pds.mjs "$f" && rm /tmp/patch-pds.mjs && fgrep -c 'noCache: true' "$f"
USER node
