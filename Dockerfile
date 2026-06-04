FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3210 \
    CODEX_HOME=/codex-home \
    ENABLE_CODEX_MONITOR=1 \
    LOG_DIR=/app/logs

COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
COPY README.md SKILL.md ./

RUN mkdir -p /app/logs /codex-home && chown -R node:node /app /codex-home

USER node

EXPOSE 3210

CMD ["node", "server.js"]
