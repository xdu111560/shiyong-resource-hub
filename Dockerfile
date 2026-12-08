FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS runtime
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Shiyong resource hub" \
      org.opencontainers.image.revision="${VCS_REF}"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    DATA_DIR=/var/lib/shiyong/data \
    UPLOADS_DIR=/var/lib/shiyong/uploads \
    PRIVATE_ICONS_DIR=/var/lib/shiyong/data/private-icons \
    BACKUP_DIR=/var/lib/shiyong/backups \
    COOKIE_SECURE=1
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server/ ./server/
COPY LICENSE THIRD_PARTY_NOTICES.md UI-SOURCES.md ./
COPY public/ ./public/
COPY content/ ./content/
COPY scripts/lib/ ./scripts/lib/
COPY scripts/maintenance.js scripts/init-admin.js scripts/audit-resources.js ./scripts/
RUN mkdir -p /var/lib/shiyong/data /var/lib/shiyong/uploads /var/lib/shiyong/backups \
    && chown -R node:node /var/lib/shiyong
USER node
EXPOSE 4173
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
