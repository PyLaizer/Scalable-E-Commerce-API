import { Global, Module } from '@nestjs/common';

export type DownstreamServiceName =
  | 'user-service'
  | 'product-catalog-service'
  | 'shopping-cart-service'
  | 'order-service'
  | 'payment-service';

export interface GatewayConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  corsOrigin: string;
  jwtAccessSecret: string;
  redisUrl: string;
  consulHost: string;
  consulPort: number;
  rateLimitTtlMs: number;
  rateLimitMax: number;
  serviceFallbackUrls: Record<DownstreamServiceName, string>;
}

export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const usersPort = parsePositiveInt(env['USERS_SERVICE_PORT'], 3001);
  const catalogPort = parsePositiveInt(env['CATALOG_SERVICE_PORT'], 3002);
  const cartPort = parsePositiveInt(env['CART_SERVICE_PORT'], 3003);
  const ordersPort = parsePositiveInt(env['ORDERS_SERVICE_PORT'], 3004);
  const paymentsPort = parsePositiveInt(env['PAYMENTS_SERVICE_PORT'], 3005);

  return {
    port: parsePositiveInt(env['API_GATEWAY_PORT'], 3000),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    corsOrigin: env['CORS_ORIGIN'] ?? '*',
    jwtAccessSecret: env['JWT_ACCESS_SECRET'] ?? 'change-me-access-secret-min-32-chars',
    redisUrl: env['REDIS_URL'] ?? 'redis://localhost:6379',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    rateLimitTtlMs: parsePositiveInt(env['RATE_LIMIT_TTL_MS'], 60_000),
    rateLimitMax: parsePositiveInt(env['RATE_LIMIT_MAX'], 100),
    serviceFallbackUrls: {
      'user-service': `http://localhost:${usersPort}`,
      'product-catalog-service': `http://localhost:${catalogPort}`,
      'shopping-cart-service': `http://localhost:${cartPort}`,
      'order-service': `http://localhost:${ordersPort}`,
      'payment-service': `http://localhost:${paymentsPort}`,
    },
  };
}

@Global()
@Module({
  providers: [
    {
      provide: GATEWAY_CONFIG,
      useFactory: (): GatewayConfig => loadGatewayConfig(),
    },
  ],
  exports: [GATEWAY_CONFIG],
})
export class GatewayConfigModule {}

