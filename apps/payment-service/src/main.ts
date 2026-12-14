import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { HttpExceptionFilter } from '@ecommerce/common';
import { AppModule } from './app.module';
import { PAYMENT_CONFIG, type PaymentConfig } from './config/payment.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  const logger = new Logger('Bootstrap');

  const config = app.get<PaymentConfig>(PAYMENT_CONFIG);

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce Payment Service')
    .setDescription(
      'Payment intent orchestration, Stripe/Mock gateway adapter, webhook verification, refunds, and transactional outbox event publishing.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(
    `Payment Service listening on http://localhost:${config.port} (provider: ${config.activeProvider})`,
  );
  logger.log(
    `Swagger documentation available at http://localhost:${config.port}/api/docs`,
  );
}

void bootstrap();
