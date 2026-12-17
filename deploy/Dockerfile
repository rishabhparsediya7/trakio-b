# Server image of the Trakio API, built by deploy/deploy.sh.
# Build context is the backend folder:  docker build -f deploy/Dockerfile .
# Works on x86 and ARM: Puppeteer uses Debian's Chromium instead of its own.

# "builder" has every dependency, including drizzle-kit for migrations.
FROM node:22-slim AS builder
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000
COPY . .

FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core ca-certificates wget \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=8000 \
    PUPPETEER_SKIP_DOWNLOAD=true PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --production --frozen-lockfile --network-timeout 600000 && yarn cache clean \
    && npm install -g tsx@4 && npm cache clean --force
# The source uses extensionless ESM imports, which plain `node dist/` can't
# resolve, so the API runs through tsx exactly like `yarn dev`.
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./
EXPOSE 8000
CMD ["tsx", "src/index.ts"]
