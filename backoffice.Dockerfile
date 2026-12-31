FROM docker.io/node:26.15.1-alpine3.25 AS node

FROM node AS deps
WORKDIR /build
ENV NODE_ENV=production

COPY .npmrc package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY tsconfig.json build-env.js ./
COPY ./src/ ./src/
RUN npm run build

# Only what a running server loads: no build tools, types or source maps.
COPY ./docker/prune-modules.js ./docker/
RUN node docker/prune-modules.js .

# Alpine with the node program, without npm: nothing installs packages at run time.
FROM docker.io/alpine:3.25 AS run
RUN apk upgrade --no-cache && \
    apk add --no-cache libatomic libstdc++ && \
    addgroup -g 1000 node && \
    adduser -u 1000 -G node -s /bin/sh -D node && \
    install -d -o node -g node /app
COPY --from=node /usr/local/bin/node /usr/local/bin/
# Fails here when a library of Node is missing: they differ between amd64 and arm64.
RUN node --version

WORKDIR /app
COPY --from=build /build/node_modules/ ./node_modules/
COPY --from=build --chown=node:node /build/build/ ./build/
COPY --from=build /build/dist/ ./dist/
COPY ./package.json ./
RUN install -o node -g node -m 644 /dev/null ./dist/env-config.js
COPY ./assets/ ./assets/

COPY ./docker-entrypoint /docker-entrypoint/
COPY --chmod=755 ./docker-entrypoint.sh /docker-entrypoint/

# A number, so that Kubernetes can check runAsNonRoot. The files of the server
# belong to root; `node` writes the settings of the browser (env-config.js and
# the admin page) and uploads in /app/<TENANT>.
USER 1000:1000

ENTRYPOINT ["/docker-entrypoint/docker-entrypoint.sh"]

ENV MZINGA_CONFIG_PATH=dist/mzinga.config.js \
    NODE_ENV=production

CMD ["node", "--require", "./dist/tracing.js", "dist/server.js"]
