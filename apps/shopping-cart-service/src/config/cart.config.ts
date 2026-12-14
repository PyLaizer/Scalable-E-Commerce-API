import { Global, Module } from '@nestjs/common';

export interface CartConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  redisUrl: string;
  rabbitmqUrl: string;
  consulHost: string;
  consulPort: number;
  cartTtlSeconds: number;
  catalogServiceFallbackUrl: string;
}

export const CART_CONFIG = Symbol('CART_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadCartConfig(
  env: NodeJS.ProcessEnv = process.env,
): CartConfig {
  const catalogPort = parsePositiveInt(env['CATALOG_SERVICE_PORT'], 3002);

  return {
    port: parsePositiveInt(env['CART_SERVICE_PORT'], 3003),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    redisUrl: env['REDIS_URL'] ?? 'redis://localhost:6379',
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    cartTtlSeconds: parsePositiveInt(env['CART_TTL_SECONDS'], 604800),
    catalogServiceFallbackUrl:
      env['CATALOG_SERVICE_FALLBACK_URL'] ??
      env['CATALOG_SERVICE_URL'] ??
      `http://localhost:${catalogPort}`,
  };
}

@Global()
@Module({
  providers: [
    {
      provide: CART_CONFIG,
      useFactory: (): CartConfig => loadCartConfig(),
    },
  ],
  exports: [CART_CONFIG],
})
export class CartConfigModule {}
