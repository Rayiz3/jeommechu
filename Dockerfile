# syntax=docker/dockerfile:1
# JMC server image: Slack bot + remote MCP + scheduler. Data lives in /data (mount a volume).

FROM node:24-slim AS build
WORKDIR /app
# Build tools only for the case where better-sqlite3 has no prebuilt binary for this platform.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsdown.config.ts ./
COPY src ./src
COPY drizzle ./drizzle
RUN pnpm build && pnpm prune --prod

FROM node:24-slim
ENV NODE_ENV=production \
  JMC_HOME=/data \
  JMC_SECRET_STORE=file
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
RUN mkdir -p /data && chown node:node /data \
  && printf '#!/bin/sh\nexec node /app/dist/cli.mjs "$@"\n' > /usr/local/bin/jmc \
  && chmod +x /usr/local/bin/jmc
USER node
VOLUME /data
EXPOSE 8787
ENTRYPOINT ["jmc"]
CMD ["serve", "--mcp-http", "--host", "0.0.0.0"]
