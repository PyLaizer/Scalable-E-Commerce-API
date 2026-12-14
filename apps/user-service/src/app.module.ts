import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  ConsulModule,
  CorrelationIdMiddleware,
  HttpExceptionFilter,
  RabbitMqModule,
} from '@ecommerce/common';
import { AppLoggerModule } from '@ecommerce/logger';
import { AuthModule } from './auth/auth.module';
import {
  UserServiceConfigModule,
  loadUserServiceConfig,
} from './config/user-service.config';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';

const bootstrapConfig = loadUserServiceConfig();
const serviceHost = process.env['SERVICE_HOST'] ?? 'localhost';
const consulHealthHost =
  process.env['CONSUL_HEALTH_HOST'] ??
  process.env['SERVICE_HOST'] ??
  'host.docker.internal';

@Module({
  imports: [
    UserServiceConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'user-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `user-service-${bootstrapConfig.port}`,
        name: 'user-service',
        address: serviceHost,
        port: bootstrapConfig.port,
        tags: ['users', 'auth'],
        healthCheckUrl: `http://${consulHealthHost}:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'user-service',
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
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
