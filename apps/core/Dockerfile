# Wingman core (T6.03). Build from the repository root:
#   docker build -f apps/core/Dockerfile -t wingman-core .
# Configuration comes from the environment and a mounted deploy folder (WINGMAN_DEPLOY_DIR); see
# deploy/prod/compose.yml. No secrets, keys or customer data are ever baked into the image.
FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter wingman --filter "@wingman/core..." \
 && pnpm --filter "@wingman/core..." run build \
 && pnpm --filter @wingman/core deploy --prod --legacy /out \
 && for p in sql charts calc; do \
      mkdir -p /out/packs/$p && cp -r packs/$p/in.pdrl.agent packs/$p/schemas /out/packs/$p/ \
      && if [ -d packs/$p/skills ]; then cp -r packs/$p/skills /out/packs/$p/; fi; \
    done

FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
RUN addgroup -S -g 10002 wingman && adduser -S -D -H -u 10002 -G wingman wingman
COPY --from=build /out /app
WORKDIR /app
USER 10002:10002
ENV NODE_ENV=production WINGMAN_HOME=/app WINGMAN_HTTP_HOST=0.0.0.0 WINGMAN_HTTP_PORT=8443
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8443/health >/dev/null || exit 1
ENTRYPOINT ["node", "/app/dist/main.js"]
