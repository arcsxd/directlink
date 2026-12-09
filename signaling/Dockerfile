# Build from the repository root:  docker build -f signaling/Dockerfile -t directlink-signaling .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY signaling/package.json signaling/
COPY frontend/package.json frontend/
RUN npm ci --workspace signaling --include-workspace-root=false --ignore-scripts
COPY shared shared
COPY signaling signaling
RUN npm run build -w signaling

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8787
COPY --from=build /app/signaling/dist/server.js ./server.js
RUN npm init -y >/dev/null && npm install ws@8 --omit=dev --no-audit --no-fund && npm cache clean --force
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "server.js"]
