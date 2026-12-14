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
  NotificationConfigModule,
  loadNotificationConfig,
} from './config/notification.config';
import { HealthController } from './health/health.controller';
import { NotificationsModule } from './notifications/notifications.module';

const bootstrapConfig = loadNotificationConfig();

@Module({
  imports: [
    NotificationConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'notification-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `notification-service-${bootstrapConfig.port}`,
        name: 'notification-service',
        address: 'localhost',
        port: bootstrapConfig.port,
        tags: ['notifications', 'email', 'sms', 'events'],
        healthCheckUrl: `http://host.docker.internal:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'notification-service',
    }),
    AdaptersModule,
    NotificationsModule,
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
