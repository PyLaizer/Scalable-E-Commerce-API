import { Global, Module } from '@nestjs/common';

export type PaymentProviderMode = 'auto' | 'stripe' | 'mock';
export type ActivePaymentProvider = 'STRIPE' | 'MOCK';

export interface PaymentConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  consulHost: string;
  consulPort: number;
  rabbitmqUrl: string;
  orderServiceFallbackUrl: string;
  paymentProviderMode: PaymentProviderMode;
  activeProvider: ActivePaymentProvider;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  outboxPollIntervalMs: number;
  outboxMaxAttempts: number;
}

export const PAYMENT_CONFIG = Symbol('PAYMENT_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseProviderMode(value: string | undefined): PaymentProviderMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'stripe' || normalized === 'mock' || normalized === 'auto') {
    return normalized;
  }
  return 'auto';
}

export function resolveActiveProvider(
  mode: PaymentProviderMode,
  stripeSecretKey: string | undefined,
): ActivePaymentProvider {
  if (mode === 'mock') {
    return 'MOCK';
  }
  if (mode === 'stripe') {
    return 'STRIPE';
  }

  const trimmedKey = stripeSecretKey?.trim() ?? '';
  if (trimmedKey.startsWith('sk_') && !trimmedKey.includes('replace_with')) {
    return 'STRIPE';
  }
  return 'MOCK';
}

export function loadPaymentConfig(
  env: NodeJS.ProcessEnv = process.env,
): PaymentConfig {
  const ordersPort = parsePositiveInt(env['ORDERS_SERVICE_PORT'], 3004);
  const paymentProviderMode = parseProviderMode(env['PAYMENT_PROVIDER']);
  const stripeSecretKey = env['STRIPE_SECRET_KEY']?.trim() ?? '';
  const stripeWebhookSecret = env['STRIPE_WEBHOOK_SECRET']?.trim() ?? '';
  const activeProvider = resolveActiveProvider(
    paymentProviderMode,
    stripeSecretKey,
  );

  return {
    port: parsePositiveInt(env['PAYMENTS_SERVICE_PORT'], 3005),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    databaseUrl:
      env['PAYMENTS_DATABASE_URL'] ??
      'postgresql://postgres:postgres@localhost:5433/payments_db?schema=public',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    orderServiceFallbackUrl:
      env['ORDER_SERVICE_FALLBACK_URL'] ??
      env['ORDER_SERVICE_URL'] ??
      `http://localhost:${ordersPort}`,
    paymentProviderMode,
    activeProvider,
    stripeSecretKey,
    stripeWebhookSecret,
    outboxPollIntervalMs: parsePositiveInt(env['OUTBOX_POLL_INTERVAL_MS'], 2000),
    outboxMaxAttempts: parsePositiveInt(env['OUTBOX_MAX_ATTEMPTS'], 5),
  };
}

@Global()
@Module({
  providers: [
    {
      provide: PAYMENT_CONFIG,
      useFactory: (): PaymentConfig => loadPaymentConfig(),
    },
  ],
  exports: [PAYMENT_CONFIG],
})
export class PaymentConfigModule {}
