# Servidor do Faves (site + contas).
# Com DATABASE_URL usa Postgres (ex.: Neon). Sem ela, usa SQLite em /data: monte um volume ali.
FROM node:22-alpine
WORKDIR /app
COPY index.html manifest.json filmes.json tmdb.json ./
COPY icones ./icones/
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY server/server.js server/store.js server/tmdb.js server/games.js server/mail.js server/automod.js server/covers.js server/books.js server/music.js ./server/
ENV PORT=3000 DB_PATH=/data/faves.db TRUST_PROXY=1 NODE_ENV=production
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.js"]
