FROM oven/bun:1-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY server ./server
COPY client ./client
COPY vendor ./vendor
COPY postage.json tsconfig.json ./

RUN mkdir -p /app/data
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
EXPOSE 3000

CMD ["bun", "server/index.ts"]
