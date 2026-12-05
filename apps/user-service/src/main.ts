import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import {
  USER_SERVICE_CONFIG,
  type UserServiceConfig,
} from './config/user-service.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = new Logger('Bootstrap');

  const config = app.get<UserServiceConfig>(USER_SERVICE_CONFIG);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Scalable E-Commerce User Service')
    .setDescription(
      'Authentication, JWT refresh token rotation, user profile management, and shipping addresses.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(`User Service listening on http://localhost:${config.port}`);
  logger.log(
    `Swagger documentation available at http://localhost:${config.port}/api/docs`,
  );
}

void bootstrap();
