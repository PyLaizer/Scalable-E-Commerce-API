# =============================================================================
# Parameterized Multi-Stage Dockerfile for Scalable E-Commerce Microservices
# Usage:
#   docker build -f infra/docker/service.Dockerfile \
#     --build-arg SERVICE_NAME=api-gateway .
# =============================================================================

ARG NODE_IMAGE=node:22-alpine

# -----------------------------------------------------------------------------
# Stage 1: Base runtime + pnpm toolchain
# -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base

RUN apk add --no-cache openssl \
  && npm install -g pnpm@12.26.0

WORKDIR /app

# -----------------------------------------------------------------------------
# Stage 2: Workspace dependency installation & service build
# -----------------------------------------------------------------------------
FROM base AS builder

# Copy root workspace manifests and all workspace package.json files first
# so pnpm install --frozen-lockfile succeeds and is cached across all services.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages/common/package.json ./packages/common/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/logger/package.json ./packages/logger/package.json
COPY apps/api-gateway/package.json ./apps/api-gateway/package.json
COPY apps/user-service/package.json ./apps/user-service/package.json
COPY apps/product-catalog-service/package.json ./apps/product-catalog-service/package.json
COPY apps/shopping-cart-service/package.json ./apps/shopping-cart-service/package.json
COPY apps/order-service/package.json ./apps/order-service/package.json
COPY apps/payment-service/package.json ./apps/payment-service/package.json
COPY apps/notification-service/package.json ./apps/notification-service/package.json

RUN pnpm install --frozen-lockfile

ARG SERVICE_NAME

COPY packages/ ./packages/
COPY apps/${SERVICE_NAME}/ ./apps/${SERVICE_NAME}/

RUN pnpm --filter "@ecommerce/${SERVICE_NAME}" --if-present run prisma:generate \
  && pnpm --filter "@ecommerce/${SERVICE_NAME}..." build \
  && mkdir -p "apps/${SERVICE_NAME}/prisma"

# -----------------------------------------------------------------------------
# Stage 3: Minimal production runner
# -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner

ARG SERVICE_NAME

RUN apk add --no-cache openssl

ENV NODE_ENV=production

WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps/${SERVICE_NAME}/package.json ./apps/${SERVICE_NAME}/package.json
COPY --from=builder --chown=node:node /app/apps/${SERVICE_NAME}/node_modules ./apps/${SERVICE_NAME}/node_modules
COPY --from=builder --chown=node:node /app/apps/${SERVICE_NAME}/dist ./apps/${SERVICE_NAME}/dist
COPY --from=builder --chown=node:node /app/apps/${SERVICE_NAME}/prisma ./apps/${SERVICE_NAME}/prisma

USER node

WORKDIR /app/apps/${SERVICE_NAME}

CMD ["node", "dist/main.js"]
