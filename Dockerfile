# syntax=docker/dockerfile:1

# Refresh digest with: docker buildx imagetools inspect node:22-slim --format '{{.Manifest.Digest}}'
# ── builder: install the workspace and build the web UI ─────────────────────
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS builder
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

# Manifests first so `pnpm install` is cached until dependencies change.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/web/package.json packages/web/package.json
RUN pnpm install --frozen-lockfile

# Sources, then build the UI to packages/web/dist.
COPY . .
# CARTO basemap key, baked into the client bundle (not a secret; it rides on
# every tile URL). Empty = watermarked tiles. .env is dockerignored, so the
# key must arrive as a build arg.
ARG VITE_CARTO_KEY=
ENV VITE_CARTO_KEY=$VITE_CARTO_KEY
RUN pnpm --filter @net3d/web build

# ── runtime: the Fastify proxy (via tsx) serving the built UI ───────────────
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime
WORKDIR /app/packages/server
# Bring over the installed workspace + built UI from the builder.
COPY --from=builder /app /app
# Writable runtime dirs owned by node (including the default compose mount target
# so fresh named volumes inherit node ownership). The rest of /app stays root-owned.
RUN mkdir -p /app/packages/server/.data/net3d-layouts /app/packages/server/.cache \
  && chown -R node:node /app/packages/server/.data /app/packages/server/.cache

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
# Absolute path so it resolves regardless of the process working directory.
ENV WEB_DIST=/app/packages/web/dist
EXPOSE 8080

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# @net3d/shared and the server both run straight from TypeScript via tsx; no
# transpile step, no pnpm/corepack needed at runtime.
CMD ["node", "--import", "tsx", "src/index.ts"]
