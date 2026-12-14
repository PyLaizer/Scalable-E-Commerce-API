# Scalable E-Commerce Microservices Platform

A production-grade, event-driven e-commerce backend built as a **TypeScript + NestJS** monorepo (`pnpm` workspaces + `Turborepo`). Designed around database-per-service isolation, distributed transactions via choreography/orchestration Sagas, Transactional Outbox reliability, resilience patterns, and centralized structured log observability.

---

## Architecture Overview

```mermaid
flowchart TB
    Client["Client / Web / Mobile"] --> GW["API Gateway (:3000)<br/>JWT Auth, RBAC, Rate Limit, Circuit Breaker"]

    GW --> US["User Service (:3001)<br/>PostgreSQL · Prisma"]
    GW --> PC["Product Catalog (:3002)<br/>MongoDB · Mongoose · MinIO"]
    GW --> SC["Shopping Cart (:3003)<br/>Redis · TTL Hash"]
    GW --> OS["Order Service (:3004)<br/>PostgreSQL · Outbox · Saga"]
    GW --> PS["Payment Service (:3005)<br/>PostgreSQL · Hexagonal · Stripe/Mock"]

    US -.->|user.registered| RMQ(("RabbitMQ<br/>Topic Exchange + DLQ"))
    PC -.->|inventory.*| RMQ
    OS <-->|order.* / payment.*| RMQ
    PS <-->|payment.*| RMQ
    RMQ --> NS["Notification Service (:3006)<br/>BullMQ · Redis · Mailpit SMTP"]

    GW --- Consul["Consul (:8500)<br/>Service Discovery"]
    Promtail["Promtail"] -->|Docker JSON Logs| Loki["Loki (:3100)"]
    Loki --> Grafana["Grafana (:3010)<br/>Structured Log Dashboards"]
```

---

## Tech Stack & Microservices

| Service | Port | Data Store | Key Responsibilities & Patterns |
| :--- | :---: | :--- | :--- |
| **`api-gateway`** | `3000` | Redis, Consul | Edge proxy, JWT verification, RBAC, Redis-backed rate limiting, Consul discovery, Circuit Breaker |
| **`user-service`** | `3001` | PostgreSQL (`user_db`, Prisma) | Registration, login, refresh-token rotation, profile & shipping addresses, `user.registered` events |
| **`product-catalog-service`** | `3002` | MongoDB (`catalog_db`, Mongoose), MinIO | Products, categories, S3/MinIO image uploads, atomic inventory reservation & release |
| **`shopping-cart-service`** | `3003` | Redis | High-speed user cart storage, item pricing snapshots, TTL expiration |
| **`order-service`** | `3004` | PostgreSQL (`order_db`, Prisma) | DDD aggregates, Order Saga orchestration, Transactional Outbox pattern, idempotent event handling |
| **`payment-service`** | `3005` | PostgreSQL (`payment_db`, Prisma) | Hexagonal architecture (ports & adapters), idempotent payment processing, refunds, webhook handling |
| **`notification-service`** | `3006` | Redis (BullMQ), Mailpit | Event-driven email delivery, BullMQ queues with exponential backoff & DLQ, Handlebars templates |

### Shared Workspace Packages
- **`@ecommerce/common`**: Consul service registration/discovery, health DTOs, shared utilities.
- **`@ecommerce/config`**: Typed environment validation (`zod`) per service.
- **`@ecommerce/contracts`**: Shared domain events, RabbitMQ routing keys, RBAC roles, pagination types.
- **`@ecommerce/logger`**: Structured `nestjs-pino` JSON logging with `x-correlation-id` propagation and secret redaction.

### Engineering Patterns Applied
- **Saga Pattern** (Order → Inventory Reservation → Payment → Confirmation / Compensation)
- **Transactional Outbox** (Guaranteed at-least-once event publishing from PostgreSQL)
- **Exponential Backoff & Dead-Letter Queues (DLQ)** (RabbitMQ & BullMQ retry pipelines)
- **Circuit Breaker & Distributed Rate Limiting** (API Gateway fault isolation)
- **Domain-Driven Design (DDD) & Hexagonal Architecture** (Clean domain boundaries in Order & Payment services)
- **Centralized Observability** (Pino JSON logs → Promtail → Loki → Grafana dashboards with correlation ID filtering)

---

## Quickstart

### Prerequisites
- **Node.js** `>= 22`
- **pnpm** `>= 9` (`corepack enable`)
- **Docker** & **Docker Compose**

### Option A: Local Development (Infra in Docker, Services on Host)

```bash
# 1. Install dependencies
pnpm install

# 2. Start core infrastructure (PostgreSQL, MongoDB, Redis, RabbitMQ, Consul, Mailpit, MinIO)
pnpm infra:up

# 3. Push Prisma schemas for all PostgreSQL-backed services
pnpm prisma:push:all

# 4. Run all microservices in watch mode via Turborepo
pnpm dev
```

### Option B: Full Containerized Stack (All Infra + All 7 Microservices)

```bash
# Build and launch the complete platform in Docker
pnpm stack:up

# Check service status / tail logs
pnpm stack:ps
pnpm stack:logs

# Tear down the stack
pnpm stack:down
```

Once running:
- **API Gateway & Swagger Docs**: `http://localhost:3000/api/docs`
- **Consul UI**: `http://localhost:8500`
- **RabbitMQ Management**: `http://localhost:15672` (`guest` / `guest`)
- **Mailpit Web UI**: `http://localhost:8025`
- **MinIO Console**: `http://localhost:9001` (`minioadmin` / `minioadmin`)

---

## Centralized Logging Observability

Launch the standalone **Loki + Promtail + Grafana** observability stack to aggregate structured Pino JSON logs from all running containers:

```bash
# Start Loki, Promtail, and Grafana
pnpm obs:up

# Stop observability stack
pnpm obs:down
```

- **Grafana**: `http://localhost:3010` (anonymous viewer enabled; admin login `admin` / `admin`)
- **Pre-provisioned Dashboard**: **E-Commerce → E-Commerce Microservices Logs**
  - Filter by `service` (multi-select) and `correlationId` (`x-correlation-id`)
  - View log volume by service, error log count (`level >= 50` / `error`), and live structured log stream.

---

## Testing & Verification

```bash
# Build all packages and services
pnpm build

# Strict TypeScript typechecking across the monorepo
pnpm typecheck

# ESLint across all workspaces
pnpm lint

# Unit & integration test suites
pnpm test

# End-to-end smoke test against a running stack (defaults to http://localhost:3000)
pnpm smoke:test
```
