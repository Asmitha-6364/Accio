FROM node:20-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY evals/package.json ./evals/

RUN pnpm install --frozen-lockfile

COPY packages/core ./packages/core
COPY apps/server ./apps/server

RUN pnpm --filter @twiggy/core build && pnpm --filter @twiggy/server build

ENV NODE_ENV=production
ENV PORT=4000
EXPOSE 4000

CMD ["node", "apps/server/dist/src/index.js"]
