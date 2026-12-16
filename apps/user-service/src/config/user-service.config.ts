import { Global, Module } from '@nestjs/common';

export interface UserServiceConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  jwtAccessExpiresIn: string;
  jwtRefreshExpiresIn: string;
  consulHost: string;
  consulPort: number;
  rabbitmqUrl: string;
  frontendUrl: string;
  emailVerificationTtlSeconds: number;
  emailVerificationCooldownSeconds: number;
}

export const USER_SERVICE_CONFIG = Symbol('USER_SERVICE_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadUserServiceConfig(
  env: NodeJS.ProcessEnv = process.env,
): UserServiceConfig {
  return {
    port: parsePositiveInt(env['USERS_SERVICE_PORT'], 3001),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    databaseUrl:
      env['USERS_DATABASE_URL'] ??
      'postgresql://postgres:postgres@localhost:5433/users_db?schema=public',
    jwtAccessSecret: env['JWT_ACCESS_SECRET'] ?? 'change-me-access-secret-min-32-chars',
    jwtRefreshSecret:
      env['JWT_REFRESH_SECRET'] ?? 'change-me-refresh-secret-min-32-chars',
    jwtAccessExpiresIn: env['JWT_ACCESS_EXPIRES_IN'] ?? '15m',
    jwtRefreshExpiresIn: env['JWT_REFRESH_EXPIRES_IN'] ?? '7d',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    frontendUrl: env['FRONTEND_URL'] ?? 'http://localhost:4000',
    emailVerificationTtlSeconds: parsePositiveInt(
      env['EMAIL_VERIFICATION_TTL_SECONDS'],
      24 * 60 * 60,
    ),
    emailVerificationCooldownSeconds: parsePositiveInt(
      env['EMAIL_VERIFICATION_COOLDOWN_SECONDS'],
      60,
    ),
  };
}

@Global()
@Module({
  providers: [
    {
      provide: USER_SERVICE_CONFIG,
      useFactory: (): UserServiceConfig => loadUserServiceConfig(),
    },
  ],
  exports: [USER_SERVICE_CONFIG],
})
export class UserServiceConfigModule {}
