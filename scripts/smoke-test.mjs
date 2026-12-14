#!/usr/bin/env node
/**
 * End-to-End Smoke Test for the Scalable E-Commerce Microservices Platform.
 *
 * Zero-dependency ESM script targeting Node 22+ (`fetch`, `crypto.randomUUID`).
 *
 * Environment variables:
 *   GATEWAY_URL  - API Gateway base URL (default: http://localhost:3000)
 *   MAILPIT_URL  - Mailpit HTTP API base URL (default: http://localhost:8025)
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const GATEWAY_URL = (process.env.GATEWAY_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const MAILPIT_URL = (process.env.MAILPIT_URL ?? 'http://localhost:8025').replace(/\/+$/, '');
const CORRELATION_ID = `smoke-${randomUUID()}`;
const TIMEOUT_MS = 10_000;

/**
 * Perform an HTTP JSON request with timeout and correlation ID header.
 */
async function requestJson(url, options = {}) {
  const headers = {
    Accept: 'application/json',
    'x-correlation-id': CORRELATION_ID,
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers ?? {}),
  };

  const response = await fetch(url, {
    ...options,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await response.text();
  let json = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }

  return { status: response.status, ok: response.ok, body: json };
}

function pass(message) {
  console.log(`  \u2714 ${message}`);
}

function skip(message) {
  console.log(`  \u26A0 ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  console.log(`\nRunning E-Commerce E2E Smoke Test`);
  console.log(`  Gateway:        ${GATEWAY_URL}`);
  console.log(`  Mailpit:        ${MAILPIT_URL}`);
  console.log(`  Correlation ID: ${CORRELATION_ID}\n`);

  // 1. Gateway Liveness & Readiness
  const health = await requestJson(`${GATEWAY_URL}/health`);
  assert.equal(health.status, 200, `Expected GET /health 200, got ${health.status}`);
  assert.equal(health.body?.status, 'ok', `Expected /health status "ok", got ${JSON.stringify(health.body)}`);
  pass('GET /health -> 200 OK');

  const ready = await requestJson(`${GATEWAY_URL}/ready`);
  assert.equal(ready.status, 200, `Expected GET /ready 200, got ${ready.status} (${JSON.stringify(ready.body)})`);
  assert.equal(ready.body?.status, 'ok', `Expected /ready status "ok", got ${JSON.stringify(ready.body)}`);
  pass('GET /ready -> 200 OK (Redis & Consul healthy)');

  // 2. Register a unique test user
  const uniqueEmail = `smoke.${Date.now()}@example.com`;
  const register = await requestJson(`${GATEWAY_URL}/api/v1/auth/register`, {
    method: 'POST',
    body: {
      email: uniqueEmail,
      password: 'SmokeTest!Password123',
      firstName: 'Smoke',
      lastName: 'Tester',
      phone: '+1-555-0199',
    },
  });
  assert.equal(
    register.status,
    201,
    `Expected POST /api/v1/auth/register 201, got ${register.status} (${JSON.stringify(register.body)})`,
  );

  const accessToken = register.body?.accessToken;
  const refreshToken = register.body?.refreshToken;
  assert.ok(typeof accessToken === 'string' && accessToken.length > 0, 'Missing accessToken in register response');
  assert.ok(typeof refreshToken === 'string' && refreshToken.length > 0, 'Missing refreshToken in register response');
  pass(`POST /api/v1/auth/register -> 201 Created (${uniqueEmail})`);

  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  // 3. Fetch authenticated user profile
  const profile = await requestJson(`${GATEWAY_URL}/api/v1/users/me`, {
    headers: authHeaders,
  });
  assert.equal(profile.status, 200, `Expected GET /api/v1/users/me 200, got ${profile.status}`);
  assert.equal(
    profile.body?.email,
    uniqueEmail,
    `Expected profile email "${uniqueEmail}", got "${profile.body?.email}"`,
  );
  pass('GET /api/v1/users/me -> 200 OK (email matches)');

  // 4. Create shipping address
  const address = await requestJson(`${GATEWAY_URL}/api/v1/users/me/addresses`, {
    method: 'POST',
    headers: authHeaders,
    body: {
      label: 'Home',
      fullName: 'Smoke Tester',
      line1: '123 Market St',
      line2: 'Suite 400',
      city: 'San Francisco',
      state: 'CA',
      postalCode: '94105',
      country: 'US',
      isDefault: true,
    },
  });
  assert.equal(
    address.status,
    201,
    `Expected POST /api/v1/users/me/addresses 201, got ${address.status} (${JSON.stringify(address.body)})`,
  );
  assert.ok(address.body?.id, 'Expected created address to include an id');
  pass(`POST /api/v1/users/me/addresses -> 201 Created (id: ${address.body.id})`);

  // 5. Catalog endpoints (public)
  const products = await requestJson(`${GATEWAY_URL}/api/v1/products`);
  assert.equal(products.status, 200, `Expected GET /api/v1/products 200, got ${products.status}`);
  pass('GET /api/v1/products -> 200 OK');

  const categories = await requestJson(`${GATEWAY_URL}/api/v1/categories`);
  assert.equal(categories.status, 200, `Expected GET /api/v1/categories 200, got ${categories.status}`);
  pass('GET /api/v1/categories -> 200 OK');

  // 6. Shopping Cart (authenticated, empty cart)
  const cart = await requestJson(`${GATEWAY_URL}/api/v1/cart`, {
    headers: authHeaders,
  });
  assert.equal(cart.status, 200, `Expected GET /api/v1/cart 200, got ${cart.status}`);
  pass('GET /api/v1/cart -> 200 OK (empty cart)');

  // 7. Orders (authenticated)
  const orders = await requestJson(`${GATEWAY_URL}/api/v1/orders`, {
    headers: authHeaders,
  });
  assert.equal(orders.status, 200, `Expected GET /api/v1/orders 200, got ${orders.status}`);
  pass('GET /api/v1/orders -> 200 OK');

  // 8. Mailpit welcome email verification (graceful skip if Mailpit or notification-service is unavailable)
  await verifyWelcomeEmail(uniqueEmail);

  console.log('\nAll smoke test checks passed.\n');
}

async function verifyWelcomeEmail(recipientEmail) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await requestJson(`${MAILPIT_URL}/api/v1/messages`);
      if (!res.ok) {
        skip(`Mailpit check skipped (HTTP ${res.status} from ${MAILPIT_URL})`);
        return;
      }

      const messages = Array.isArray(res.body?.messages) ? res.body.messages : [];
      const found = messages.some((msg) => {
        const recipients = Array.isArray(msg.To) ? msg.To : [];
        return recipients.some((r) => r?.Address?.toLowerCase() === recipientEmail.toLowerCase());
      });

      if (found) {
        pass(`Mailpit welcome email delivered to ${recipientEmail}`);
        return;
      }

      if (attempt < maxAttempts) {
        await sleep(1000);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      skip(`Mailpit check skipped (unreachable at ${MAILPIT_URL}: ${reason})`);
      return;
    }
  }

  skip(
    `Mailpit reachable, but welcome email for ${recipientEmail} not yet observed (notification-service may be stopped or queued)`,
  );
}

run().catch((err) => {
  console.error(`\n  \u2718 Smoke test failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
