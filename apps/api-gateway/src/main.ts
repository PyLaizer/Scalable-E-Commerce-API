import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { GATEWAY_CONFIG, type GatewayConfig } from './config/gateway.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  const config = app.get<GatewayConfig>(GATEWAY_CONFIG);

  app.use(helmet());

  const corsOrigin =
    config.corsOrigin === '*'
      ? true
      : config.corsOrigin
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0);

  app.enableCors({
    origin: corsOrigin,
    credentials: true,
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce API Gateway')
    .setDescription(
      'Edge API Gateway handling authentication, RBAC, rate limiting, service discovery, and circuit breaking.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(`API Gateway listening on http://localhost:${config.port}`);
  logger.log(`Swagger documentation available at http://localhost:${config.port}/api/docs`);
}

void bootstrap();
