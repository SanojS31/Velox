# syntax=docker/dockerfile:1.7
# The API with its embedded ingestion worker. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t velox-api .

# Node 22, as in .nvmrc. Pin a patch version here to make builds fully repeatable.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Production dependencies of the API and the workspace packages it uses, nothing else (no Next.js).
# Every workspace package is copied, because a frozen install checks all of them against the
# lockfile. The cache mount keeps downloaded packages between builds.
FROM base AS deps
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter "@docmind/api..."

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# The commit, reported by /api/v1/health so a deploy can be confirmed.
ARG GIT_COMMIT=""
ENV NODE_ENV=production \
    PORT=4000 \
    GIT_COMMIT=${GIT_COMMIT}
WORKDIR /app
COPY --from=deps --chown=node:node /app /app
USER node
WORKDIR /app/apps/api
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# The workspace packages are TypeScript sources; tsx runs them without a separate build step.
# Node runs directly, not through pnpm, so it receives SIGTERM and shuts down cleanly.
CMD ["node", "--import", "tsx", "src/server.ts"]
