import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  ConsulModule,
  CorrelationIdMiddleware,
  HttpExceptionFilter,
  RabbitMqModule,
} from '@ecommerce/common';
import { AppLoggerModule } from '@ecommerce/logger';
import { AdaptersModule } from './adapters/adapters.module';
import { OrderConfigModule, loadOrderConfig } from './config/order.config';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { OutboxModule } from './outbox/outbox.module';
import { PrismaModule } from './prisma/prisma.module';
import { OrderSagaModule } from './saga/order-saga.module';

const bootstrapConfig = loadOrderConfig();
const serviceHost = process.env['SERVICE_HOST'] ?? 'localhost';
const consulHealthHost =
  process.env['CONSUL_HEALTH_HOST'] ??
  process.env['SERVICE_HOST'] ??
  'host.docker.internal';

@Module({
  imports: [
    OrderConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'order-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `order-service-${bootstrapConfig.port}`,
        name: 'order-service',
        address: serviceHost,
        port: bootstrapConfig.port,
        tags: ['orders', 'checkout', 'saga'],
        healthCheckUrl: `http://${consulHealthHost}:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'order-service',
    }),
    PrismaModule,
    AdaptersModule,
    OutboxModule,
    OrdersModule,
    OrderSagaModule,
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
