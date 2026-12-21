# syntax=docker/dockerfile:1
# Stage 1: install all dependencies, type-check and build the client.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts vitest.config.ts ./
COPY shared ./shared
COPY server ./server
COPY client ./client
COPY tests ./tests
RUN npm run build

# Stage 2: runtime image with production dependencies only, running as the non-root `node` user.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY tsconfig.json ./
COPY shared ./shared
COPY server ./server
COPY --from=build /app/dist ./dist
# Mutable data (edited content, uploaded backgrounds) lives in a volume mounted here.
RUN mkdir -p /data && chown node:node /data
ENV DATA_DIR=/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# PUBLIC_URL (e.g. https://example.com) is required at runtime; set TRUST_PROXY=1 behind one reverse proxy.
CMD ["node", "--import", "tsx", "server/index.ts"]
