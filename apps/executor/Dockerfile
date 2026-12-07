# Wingman executor (T3.01, docs/contracts/executor-v1.md). Build from the repository root:
#   docker build -f apps/executor/Dockerfile -t wingman-executor .
# Run it only with the hardening flags in infrastructure/dev/compose.yml (service "executor").
FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/executor/package.json apps/executor/
RUN pnpm install --frozen-lockfile --filter wingman --filter "@wingman/executor..."
COPY packages/shared packages/shared
COPY apps/executor apps/executor
RUN pnpm --filter "@wingman/executor..." run build \
 && pnpm --filter @wingman/executor deploy --prod --legacy /out

FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
RUN addgroup -S -g 10001 wingman \
 && adduser -S -D -H -u 10001 -G wingman wingman \
 && mkdir -p /run/wingman && chown 10001:10001 /run/wingman
COPY --from=build /out /app
WORKDIR /app
USER 10001:10001
ENV NODE_ENV=production WINGMAN_EXECUTOR_SOCKET=/run/wingman/executor.sock
ENTRYPOINT ["node", "/app/dist/main.js"]
