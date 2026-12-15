# build from the repository root: docker compose -f test/e2e/docker-compose.yml up --build
FROM mcr.microsoft.com/playwright:v1.66.0-noble AS base
LABEL org.opencontainers.image.source=https://github.com/playcanvas/editor
WORKDIR /usr/src/editor

FROM base AS install
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS run
COPY --from=install /usr/src/editor/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY test/e2e ./test/e2e

ENV CI=true
CMD ["npm", "run", "test:e2e"]
