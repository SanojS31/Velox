# syntax=docker/dockerfile:1.7
# The Next.js web app as a standalone server. Build from the repository root:
#   docker build -f apps/web/Dockerfile --build-arg API_ORIGIN=https://api.example.com -t velox-web .
# API_ORIGIN is fixed at build time: Next writes the /api/v1 rewrite into the build.

# Node 22, as in .nvmrc. Pin a patch version here to make builds fully repeatable.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@docmind/web..."
ARG API_ORIGIN=http://localhost:4000
ENV API_ORIGIN=${API_ORIGIN} \
    NEXT_OUTPUT=standalone
RUN pnpm --filter @docmind/web build

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
# The standalone folder holds server.js and only the node_modules files the app uses.
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/login').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
