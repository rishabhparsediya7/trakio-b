# Server image of the Trakio API, built by deploy/deploy.sh.
# Build context is the backend folder:  docker build -f deploy/Dockerfile .
# Works on x86 and ARM: Puppeteer uses Debian's Chromium instead of its own.

# "builder" has every dependency, including drizzle-kit for migrations.
FROM node:22-slim AS builder
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000
COPY . .

# The model behind category guesses, checked against its known hashes.
FROM node:22-slim AS model
COPY scripts/fetch-model.mjs .
RUN node fetch-model.mjs /model

FROM node:22-slim
ARG RELEASE_REVISION=local
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core ca-certificates wget \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=8000 \
    RELEASE_REVISION=${RELEASE_REVISION} \
    PUPPETEER_SKIP_DOWNLOAD=true PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    ONNXRUNTIME_NODE_INSTALL_CUDA=skip
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --production --frozen-lockfile --network-timeout 600000 && yarn cache clean \
    && cd node_modules/onnxruntime-node/bin/napi-v3 && rm -rf darwin win32 && cd /app \
    && npm install -g tsx@4 && npm cache clean --force
# The source uses extensionless ESM imports, which plain `node dist/` can't
# resolve, so the API runs through tsx exactly like `yarn dev`.
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./
COPY --from=model /model ./models/bge-small
EXPOSE 8000
CMD ["tsx", "src/index.ts"]
