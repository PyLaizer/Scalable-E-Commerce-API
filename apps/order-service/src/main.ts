import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { HttpExceptionFilter } from '@ecommerce/common';
import { AppModule } from './app.module';
import { ORDER_CONFIG, type OrderConfig } from './config/order.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  const config = app.get<OrderConfig>(ORDER_CONFIG);

  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce Order Service')
    .setDescription(
      'Order lifecycle management, checkout saga orchestration, and transactional outbox event publishing.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(`Order Service listening on http://localhost:${config.port}`);
  logger.log(
    `Swagger documentation available at http://localhost:${config.port}/api/docs`,
  );
}

void bootstrap();
