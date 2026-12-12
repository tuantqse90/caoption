# The operator service as a container. Build context: the repository root,
# after `just build` (the image needs blueprint/plutus.json, which only the
# on-chain build produces).
#
#   just build
#   docker compose -f deploy/compose.yml up -d --build
FROM node:22-bookworm-slim

WORKDIR /app
# The shared .env (network name, blank connection keys) and the blueprint:
# the two seams the off-chain component reads.
COPY .env ./.env
COPY blueprint/plutus.json ./blueprint/plutus.json

WORKDIR /app/off-chain
COPY off-chain/package.json off-chain/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY off-chain/tsconfig.json ./
COPY off-chain/scripts ./scripts
COPY off-chain/src ./src
COPY off-chain/deployments ./deployments
RUN npm run --silent bundle-blueprint

ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=8787
EXPOSE 8787
# Closed positions are kept here between runs.
VOLUME /app/off-chain/.tick
CMD ["node", "--import", "tsx", "src/cli.ts", "serve"]
