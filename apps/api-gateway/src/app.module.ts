import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type Redis from 'ioredis';
import {
  ConsulModule,
  CorrelationIdMiddleware,
  HttpExceptionFilter,
} from '@ecommerce/common';
import { AppLoggerModule } from '@ecommerce/logger';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import {
  GATEWAY_CONFIG,
  GatewayConfigModule,
  loadGatewayConfig,
  type GatewayConfig,
} from './config/gateway.config';
import { HealthController } from './health/health.controller';
import { CircuitBreakerService } from './proxy/circuit-breaker.service';
import { ProxyController } from './proxy/proxy.controller';
import { ProxyService } from './proxy/proxy.service';
import { REDIS_CLIENT, RedisModule } from './redis/redis.module';
import { RedisThrottlerStorage } from './throttler/redis-throttler.storage';

const bootstrapConfig = loadGatewayConfig();
const serviceHost = process.env['SERVICE_HOST'] ?? 'localhost';
const consulHealthHost =
  process.env['CONSUL_HEALTH_HOST'] ??
  process.env['SERVICE_HOST'] ??
  'host.docker.internal';

@Module({
  imports: [
    GatewayConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'api-gateway',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `api-gateway-${bootstrapConfig.port}`,
        name: 'api-gateway',
        address: serviceHost,
        port: bootstrapConfig.port,
        tags: ['gateway', 'edge'],
        healthCheckUrl: `http://${consulHealthHost}:${bootstrapConfig.port}/health`,
      },
    }),
    RedisModule,
    ThrottlerModule.forRootAsync({
      inject: [GATEWAY_CONFIG, REDIS_CLIENT],
      useFactory: (config: GatewayConfig, redis: Redis) => ({
        throttlers: [
          {
            name: 'default',
            ttl: config.rateLimitTtlMs,
            limit: config.rateLimitMax,
          },
        ],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    JwtModule.registerAsync({
      inject: [GATEWAY_CONFIG],
      useFactory: (config: GatewayConfig) => ({
        secret: config.jwtAccessSecret,
      }),
    }),
  ],
  controllers: [HealthController, ProxyController],
  providers: [
    CircuitBreakerService,
    ProxyService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*path');
  }
}
