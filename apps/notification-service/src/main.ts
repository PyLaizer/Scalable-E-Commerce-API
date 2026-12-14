import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { HttpExceptionFilter } from '@ecommerce/common';
import { AppModule } from './app.module';
import {
  NOTIFICATION_CONFIG,
  type NotificationConfig,
} from './config/notification.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  const config = app.get<NotificationConfig>(NOTIFICATION_CONFIG);

  app.useGlobalFilters(new HttpExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce Notification Service')
    .setDescription(
      'Event-driven transactional email and SMS notification dispatcher consuming RabbitMQ domain events with idempotent deduplication and DLQ support.',
    )
    .setVersion('1.0.0')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(
    `Notification Service listening on http://localhost:${config.port}`,
  );
  logger.log(
    `Swagger documentation available at http://localhost:${config.port}/api/docs`,
  );
}

void bootstrap();
