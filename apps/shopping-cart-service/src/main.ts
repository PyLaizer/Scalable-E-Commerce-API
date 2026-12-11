import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { CART_CONFIG, type CartConfig } from './config/cart.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  const config = app.get<CartConfig>(CART_CONFIG);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce Shopping Cart Service')
    .setDescription(
      'Redis-backed shopping cart with sliding TTL, live Catalog price/stock refresh, circuit-broken fallback, and order-cleared event handling.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(
    `Shopping Cart Service listening on http://localhost:${config.port}`,
  );
  logger.log(
    `Swagger documentation available at http://localhost:${config.port}/api/docs`,
  );
}

void bootstrap();
