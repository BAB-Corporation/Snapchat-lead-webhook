FROM node:20-alpine

WORKDIR /app

# Non-root user for runtime
RUN addgroup -S app && adduser -S app -G app \
  && mkdir -p /app/data && chown app:app /app/data

COPY --chown=app:app package.json server.js ./

ENV PORT=3011 \
    NODE_ENV=production \
    ODOO_PENDING_FILE=/app/data/odoo-pending.json

EXPOSE 3011

USER app

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3011)+'/snap-leads/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
