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
import {
  PaymentConfigModule,
  loadPaymentConfig,
} from './config/payment.config';
import { HealthController } from './health/health.controller';
import { OutboxModule } from './outbox/outbox.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';

const bootstrapConfig = loadPaymentConfig();

@Module({
  imports: [
    PaymentConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'payment-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `payment-service-${bootstrapConfig.port}`,
        name: 'payment-service',
        address: 'localhost',
        port: bootstrapConfig.port,
        tags: ['payments', 'stripe', 'webhooks', 'billing'],
        healthCheckUrl: `http://host.docker.internal:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'payment-service',
    }),
    PrismaModule,
    AdaptersModule,
    OutboxModule,
    PaymentsModule,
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
