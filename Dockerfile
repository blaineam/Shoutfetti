FROM node:26-slim AS build
WORKDIR /app
# The encrypted-database module compiles a small native part.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN node scripts/third-party-notices.ts THIRD-PARTY-NOTICES.txt
RUN npm run build && mkdir -p dist/public-site && (if grep -q '"site:build"' package.json; then npm run site:build && cp -R site/dist/. dist/public-site/ && (! grep -rIl '\[to be set' dist/public-site || (echo 'STOP: the legal pages still have [to be set] placeholders (site/src/hosted.json)'; exit 1)); fi) && npm prune --omit=dev

FROM node:26-slim
WORKDIR /app
# ffmpeg turns a GIF into a short video, which is what Instagram takes.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production SHOUTFETTI_DATA=/data SHOUTFETTI_HOST=0.0.0.0 SHOUTFETTI_SCRATCH=/scratch
COPY --from=build /app/package.json /app/LICENSE /app/THIRD-PARTY-NOTICES.txt ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY --from=build /app/bin ./bin
COPY --from=build /app/scripts/make-send-key.ts ./scripts/make-send-key.ts
COPY --from=build /app/scripts/cutover-import.ts ./scripts/cutover-import.ts
COPY --from=build /app/assets ./assets
COPY --from=build /app/i18n ./i18n
COPY --from=build /app/web/dist ./web/dist
# The public marketing site (built by `npm run site:build` into site/dist when this checkout has it; empty otherwise, and the sign-up page is the front page).
COPY --from=build /app/dist/public-site ./public-site
RUN mkdir /data /scratch && chown node:node /data /scratch
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=60s CMD node -e "fetch('http://localhost:8787/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server/index.ts"]
