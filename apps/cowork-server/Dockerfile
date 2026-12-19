# Ari team server. Build from the repository root:
#   docker build -f apps/cowork-server/Dockerfile -t ari-cowork-server .
#   docker run -p 7420:7420 -v ari-cowork:/data ari-cowork-server
# Published as ghcr.io/j35dev/ari-team-server on every release.
# On first start it makes a signup token, prints it once in the log and keeps it
# in /data/signup-token. Only someone with it can create a team.

# The bundle is plain JavaScript, so it is built once on the builder's own platform.
FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
# Only what the server needs from the monorepo: its own package and the shared contracts.
COPY package.json pnpm-lock.yaml ./
COPY packages/contracts packages/contracts
COPY apps/cowork-server apps/cowork-server
RUN printf 'packages:\n  - apps/cowork-server\n  - packages/contracts\n' > pnpm-workspace.yaml \
 && pnpm install --filter @ari/cowork-server... --no-frozen-lockfile --ignore-scripts \
 && pnpm --filter @ari/cowork-server build

FROM node:24-slim
WORKDIR /app
COPY --from=build /repo/apps/cowork-server/dist ./dist
ENV NODE_ENV=production PORT=7420 ARI_COWORK_DATA=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 7420
USER node
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/main.js"]
