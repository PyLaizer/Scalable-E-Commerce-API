import { Global, Module } from '@nestjs/common';

export interface OrderConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  consulHost: string;
  consulPort: number;
  rabbitmqUrl: string;
  cartServiceFallbackUrl: string;
  outboxPollIntervalMs: number;
  outboxMaxAttempts: number;
}

export const ORDER_CONFIG = Symbol('ORDER_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadOrderConfig(
  env: NodeJS.ProcessEnv = process.env,
): OrderConfig {
  const cartPort = parsePositiveInt(env['CART_SERVICE_PORT'], 3003);

  return {
    port: parsePositiveInt(env['ORDERS_SERVICE_PORT'], 3004),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    databaseUrl:
      env['ORDERS_DATABASE_URL'] ??
      'postgresql://postgres:postgres@localhost:5433/orders_db?schema=public',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    cartServiceFallbackUrl:
      env['CART_SERVICE_FALLBACK_URL'] ??
      env['CART_SERVICE_URL'] ??
      `http://localhost:${cartPort}`,
    outboxPollIntervalMs: parsePositiveInt(env['OUTBOX_POLL_INTERVAL_MS'], 2000),
    outboxMaxAttempts: parsePositiveInt(env['OUTBOX_MAX_ATTEMPTS'], 5),
  };
}

@Global()
@Module({
  providers: [
    {
      provide: ORDER_CONFIG,
      useFactory: (): OrderConfig => loadOrderConfig(),
    },
  ],
  exports: [ORDER_CONFIG],
})
export class OrderConfigModule {}
