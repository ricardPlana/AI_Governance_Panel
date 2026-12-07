# syntax=docker/dockerfile:1.7
#
# The whole panel as local containers: one Dockerfile, one target per service in
# docker/docker-compose.yml. Build context is the repo root (see .dockerignore).
#
#   tools  Node 22 with the workspace built — runs migrations, config sync and the seed
#   api    the bundle SWA deploys (npm run build:api), on the Azure Functions host image
#   web    the Vite build behind nginx, standing in for Static Web Apps
#
# Local development only. Production is Static Web Apps + Azure SQL, deployed from infra/.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG FUNCTIONS_IMAGE=mcr.microsoft.com/azure-functions/node:4-node22
ARG NGINX_IMAGE=nginx:1.27-alpine

# --- Dependencies: manifests first, so a source edit does not re-run npm ci ----------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/collectors/package.json packages/collectors/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM deps AS source
COPY . .

# --- tools ---------------------------------------------------------------------------------------
# Scripts resolve @aigov/core from dist (docs/operations.md, rule 4), so the build is part of the image:
# a container can never run a script against a core older than the source it was built from.
FROM source AS tools
RUN npx tsc --build
CMD ["sh", "-c", "npx tsx scripts/migrate.ts && npx tsx scripts/sync-config.ts"]

# --- api -----------------------------------------------------------------------------------------
FROM source AS api-build
RUN npm run build:api

FROM ${FUNCTIONS_IMAGE} AS api
ENV AzureWebJobsScriptRoot=/home/site/wwwroot \
    AzureFunctionsJobHost__Logging__Console__IsEnabled=true \
    AzureWebJobsSecretStorageType=files
# Self-contained: build:api bundles core and every dependency, so there is nothing to install here.
COPY --from=api-build /repo/apps/api/deploy/ /home/site/wwwroot/

# --- web -----------------------------------------------------------------------------------------
FROM source AS web-build
RUN npm run build:web

FROM ${NGINX_IMAGE} AS web
# Only AIGOV_* variables are substituted into the template, so nginx's own $uri, $host… survive.
ENV NGINX_ENVSUBST_FILTER=AIGOV_
COPY docker/app/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 docker/app/15-aigov-principal.envsh /docker-entrypoint.d/15-aigov-principal.envsh
# A Windows checkout may have turned the script's line endings into CRLF, which sh cannot source.
RUN sed -i 's/\r$//' /docker-entrypoint.d/15-aigov-principal.envsh
COPY --from=web-build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
