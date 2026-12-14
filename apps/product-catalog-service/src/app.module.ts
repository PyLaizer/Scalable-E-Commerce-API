import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import {
  ConsulModule,
  CorrelationIdMiddleware,
  HttpExceptionFilter,
  RabbitMqModule,
} from '@ecommerce/common';
import { AppLoggerModule } from '@ecommerce/logger';
import { CatalogCacheModule } from './cache/catalog-cache.module';
import { CategoriesModule } from './categories/categories.module';
import {
  CATALOG_CONFIG,
  CatalogConfigModule,
  loadCatalogConfig,
  type CatalogConfig,
} from './config/catalog.config';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './inventory/inventory.module';
import { ProductsModule } from './products/products.module';
import { StorageModule } from './storage/storage.module';

const bootstrapConfig = loadCatalogConfig();
const serviceHost = process.env['SERVICE_HOST'] ?? 'localhost';
const consulHealthHost =
  process.env['CONSUL_HEALTH_HOST'] ??
  process.env['SERVICE_HOST'] ??
  'host.docker.internal';

@Module({
  imports: [
    CatalogConfigModule,
    AppLoggerModule.forRoot({
      serviceName: 'product-catalog-service',
      level: bootstrapConfig.logLevel,
      pretty: bootstrapConfig.nodeEnv !== 'production',
    }),
    ConsulModule.forRoot({
      host: bootstrapConfig.consulHost,
      port: bootstrapConfig.consulPort,
      service: {
        id: `product-catalog-service-${bootstrapConfig.port}`,
        name: 'product-catalog-service',
        address: serviceHost,
        port: bootstrapConfig.port,
        tags: ['catalog', 'products', 'categories', 'inventory'],
        healthCheckUrl: `http://${consulHealthHost}:${bootstrapConfig.port}/health`,
      },
    }),
    RabbitMqModule.forRoot({
      url: bootstrapConfig.rabbitmqUrl,
      serviceName: 'product-catalog-service',
    }),
    MongooseModule.forRootAsync({
      inject: [CATALOG_CONFIG],
      useFactory: (config: CatalogConfig) => ({
        uri: config.mongoUri,
      }),
    }),
    CatalogCacheModule,
    StorageModule,
    CategoriesModule,
    ProductsModule,
    InventoryModule,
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
