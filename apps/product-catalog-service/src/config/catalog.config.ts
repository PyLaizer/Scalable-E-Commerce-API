import { Global, Module } from '@nestjs/common';

export interface S3StorageConfig {
  endpoint: string;
  publicUrl: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  presignedUrlExpiresInSeconds: number;
}

export interface CatalogConfig {
  port: number;
  nodeEnv: string;
  logLevel: string;
  mongoUri: string;
  redisUrl: string;
  rabbitmqUrl: string;
  consulHost: string;
  consulPort: number;
  cacheTtlSeconds: number;
  stockReservationTtlMs: number;
  s3: S3StorageConfig;
}

export const CATALOG_CONFIG = Symbol('CATALOG_CONFIG');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  return fallback;
}

export function loadCatalogConfig(
  env: NodeJS.ProcessEnv = process.env,
): CatalogConfig {
  const s3Endpoint = env['S3_ENDPOINT'] ?? 'http://localhost:9000';

  return {
    port: parsePositiveInt(env['CATALOG_SERVICE_PORT'], 3002),
    nodeEnv: env['NODE_ENV'] ?? 'development',
    logLevel: env['LOG_LEVEL'] ?? 'debug',
    mongoUri:
      env['CATALOG_MONGODB_URI'] ??
      'mongodb://root:rootpassword@localhost:27017/catalog_db?authSource=admin',
    redisUrl: env['REDIS_URL'] ?? 'redis://localhost:6379',
    rabbitmqUrl: env['RABBITMQ_URL'] ?? 'amqp://guest:guest@localhost:5672',
    consulHost: env['CONSUL_HOST'] ?? 'localhost',
    consulPort: parsePositiveInt(env['CONSUL_PORT'], 8500),
    cacheTtlSeconds: parsePositiveInt(env['CATALOG_CACHE_TTL_SECONDS'], 300),
    stockReservationTtlMs: parsePositiveInt(
      env['STOCK_RESERVATION_TTL_MS'],
      900_000,
    ),
    s3: {
      endpoint: s3Endpoint,
      publicUrl: env['S3_PUBLIC_URL'] ?? s3Endpoint,
      region: env['S3_REGION'] ?? 'us-east-1',
      bucket: env['S3_BUCKET'] ?? 'product-images',
      accessKey: env['S3_ACCESS_KEY'] ?? 'minioadmin',
      secretKey: env['S3_SECRET_KEY'] ?? 'minioadmin',
      forcePathStyle: parseBoolean(env['S3_FORCE_PATH_STYLE'], true),
      presignedUrlExpiresInSeconds: parsePositiveInt(
        env['S3_PRESIGNED_URL_EXPIRES_IN_SECONDS'],
        300,
      ),
    },
  };
}

@Global()
@Module({
  providers: [
    {
      provide: CATALOG_CONFIG,
      useFactory: (): CatalogConfig => loadCatalogConfig(),
    },
  ],
  exports: [CATALOG_CONFIG],
})
export class CatalogConfigModule {}
