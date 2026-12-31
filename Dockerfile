# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /build

COPY package.json package-lock.json ./
RUN npm ci

COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci

COPY tsconfig.json ./
COPY server ./server
COPY shared ./shared
COPY web ./web

RUN npm run build && npm --prefix web run build

FROM node:22-alpine AS prod-deps
WORKDIR /deps

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4186 \
    FOREVER_DRY_RUN=false \
    FOREVER_ALLOW_LOCAL_TEST_BILLING=false \
    FOREVER_WRITE_RPM=90

COPY package.json ./
COPY --from=prod-deps /deps/node_modules ./node_modules
COPY --from=builder /build/dist/server ./dist/server
COPY --from=builder /build/dist/shared ./dist/shared
COPY --from=builder /build/web/dist ./web/dist

RUN mkdir -p /app/data/vault && chown -R node:node /app

USER node

EXPOSE 4186

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4186) + '/api/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "dist/server/index.js"]
