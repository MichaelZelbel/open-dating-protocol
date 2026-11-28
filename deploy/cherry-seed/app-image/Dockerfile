# Written by the factory beside the exported app, never in it (apps/cherry-seed/** is the owner's).
# It is apps/cherry-seed/Dockerfile with ONE added line: the fictional portraits the app references are
# put into its public/ folder before the build, so the app serves them. tests/test_cherry_seed_images.py
# fails if this file drifts from the app's own Dockerfile in any other way.
# The app as a Node server, for self-hosting. Lovable's own build (`bun run build`)
# is untouched: only this image selects Nitro's Node preset.
#
#   docker build -t cherishly .
#   docker run -p 3000:3000 cherishly
#
# Every setting, including the backend address and key, comes from the environment at run time:
#
#   docker run -p 3000:3000 -e APP_SUPABASE_URL=https://<your-api> \
#     -e APP_SUPABASE_PUBLISHABLE_KEY=<publishable key> cherishly
FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile
COPY . .
COPY --from=portraits . public/images/people/
RUN NITRO_PRESET=node-server bun run build

FROM node:22-slim AS runtime
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/.output ./.output
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"
CMD ["node", ".output/server/index.mjs"]
