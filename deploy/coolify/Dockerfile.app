# Builds one app from HeyPuter/everything, pointed at this container instead
# of Puter's cloud, and runs it with the storage server (server/). APP names
# the folder in src/ and apps/; UPSTREAM_REF pins the upstream revision,
# because apps/<APP>/patch.mjs edits its source.
FROM node:24-alpine AS build
RUN apk add --no-cache git
ARG APP
ARG UPSTREAM_REF
RUN test -n "$APP" && test -n "$UPSTREAM_REF" || (echo "APP and UPSTREAM_REF build args are required" && exit 1)
WORKDIR /everything
RUN git init -q . \
 && git remote add origin https://github.com/HeyPuter/everything.git \
 && git sparse-checkout set --no-cone "/src/${APP}/" /dev/ /LICENSE \
 && git fetch -q --depth 1 --filter=blob:none origin "$UPSTREAM_REF" \
 && git checkout -q FETCH_HEAD
COPY server/ /server/
COPY apps/patch-lib.mjs /apps/
COPY apps/${APP}/ /apps/${APP}/
RUN node "/apps/${APP}/patch.mjs" "src/${APP}"
WORKDIR /everything/src/${APP}
RUN npm ci && npm test && npm run build && ! grep -rlE "js\.puter\.com/v2|api\.puter\.com" dist
RUN cd /server && node --test

FROM node:24-alpine
ARG APP
WORKDIR /app
COPY server/package.json server/*.mjs ./
COPY --from=build /everything/src/${APP}/dist ./dist
COPY --from=build /everything/LICENSE ./dist/LICENSE.txt
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production DATA_DIR=/data APP_DIR=/app/dist PORT=8080 APP_ID=${APP}
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.mjs"]
