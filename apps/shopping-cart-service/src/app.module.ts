import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  ConsulModule,
  CorrelationIdMiddleware,
  HttpExceptionFilter,
  RabbitMqModule,
} from '@ecommerce/common';
import { AppLoggerModule } from '@ecommerce/logger';
import { CartModule } from './cart/cart.module';
import { CatalogModule } from './catalog/catalog.module';
import { CartConfigModule, loadCartConfig } from './config/cart.config';
import { CartEventsModule } from './events/cart-events.module';
import { HealthController } from './health/health.controller';
import { CartRedisModule } from './redis/cart-redis.module';

const bootstrapConfig = loadCartConfig();
const serviceHost = process.env['SERVICE_HOST'] ?? 'localhost';
const consulHealthHost =
  process.env['CONSUL_HEALTH_HOST'] ??
  process.env['SERVICE_HOST'] ??
  'host.docker.internal';

@Module({
  imports: [
    CartConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'shopping-cart-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `shopping-cart-service-${bootstrapConfig.port}`,
        name: 'shopping-cart-service',
        address: serviceHost,
        port: bootstrapConfig.port,
        tags: ['cart', 'shopping-cart'],
        healthCheckUrl: `http://${consulHealthHost}:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'shopping-cart-service',
    }),
    CartRedisModule,
    CatalogModule,
    CartModule,
    CartEventsModule,
  ],
  controllers: [HealthController],
  providers: [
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
