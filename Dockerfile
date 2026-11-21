FROM node:20-alpine

WORKDIR /app

# Non-root user for runtime
RUN addgroup -S app && adduser -S app -G app \
  && mkdir -p /app/data \
  && chown -R app:app /app

COPY --chown=app:app server.js ./

ENV PORT=3000 \
    NODE_ENV=production \
    LEADS_FILE=/app/data/leads.jsonl

EXPOSE 3000

USER app

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3000)+'/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
