import { Global, Module } from '@nestjs/common';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export interface NotificationConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  redisUrl: string;
  rabbitmqUrl: string;
  consulHost: string;
  consulPort: number;
  userServiceFallbackUrl: string;
  smtp: SmtpConfig;
  dedupTtlSeconds: number;
  contactCacheTtlSeconds: number;
}

export const NOTIFICATION_CONFIG = Symbol('NOTIFICATION_CONFIG');

const DEFAULT_DEDUP_TTL_SECONDS = 604_800; // 7 days
const DEFAULT_CONTACT_CACHE_TTL_SECONDS = 2_592_000; // 30 days

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadNotificationConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationConfig {
  const usersServicePort = parsePositiveInt(env['USERS_SERVICE_PORT'], 3001);
  const smtpUser = env['SMTP_USER']?.trim() || undefined;
  const smtpPass = env['SMTP_PASS']?.trim() || undefined;

  return {
    port: parsePositiveInt(env['NOTIFICATIONS_SERVICE_PORT'], 3006),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    redisUrl: env['REDIS_URL'] ?? 'redis://localhost:6379',
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    userServiceFallbackUrl:
      env['USER_SERVICE_FALLBACK_URL'] ??
      env['USER_SERVICE_URL'] ??
      `http://localhost:${usersServicePort}`,
    smtp: {
      host: env['SMTP_HOST'] ?? 'localhost',
      port: parsePositiveInt(env['SMTP_PORT'], 1025),
      secure: env['SMTP_SECURE'] === 'true',
      ...(smtpUser ? { user: smtpUser } : {}),
      ...(smtpPass ? { pass: smtpPass } : {}),
      from: env['SMTP_FROM'] ?? 'no-reply@scalable-ecommerce.local',
    },
    dedupTtlSeconds: parsePositiveInt(
      env['NOTIFICATION_DEDUP_TTL_SECONDS'],
      DEFAULT_DEDUP_TTL_SECONDS,
    ),
    contactCacheTtlSeconds: parsePositiveInt(
      env['NOTIFICATION_CONTACT_CACHE_TTL_SECONDS'],
      DEFAULT_CONTACT_CACHE_TTL_SECONDS,
    ),
  };
}

@Global()
@Module({
  providers: [
    {
      provide: NOTIFICATION_CONFIG,
      useFactory: (): NotificationConfig => loadNotificationConfig(),
    },
  ],
  exports: [NOTIFICATION_CONFIG],
})
export class NotificationConfigModule {}
