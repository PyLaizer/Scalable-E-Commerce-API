import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Connection } from 'mongoose';
import {
  RabbitMqService,
  type DependencyHealth,
  type HealthCheckResponse,
} from '@ecommerce/common';
import { CatalogCacheService } from '../cache/catalog-cache.service';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    @InjectConnection()
    private readonly mongoConnection: Connection,
    private readonly cache: CatalogCacheService,
    private readonly rabbitMqService: RabbitMqService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe for Product Catalog Service' })
  @ApiResponse({ status: 200, description: 'Product Catalog Service is alive' })
  getHealth(): HealthCheckResponse {
    return {
      status: 'ok',
      service: 'product-catalog-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  @Get('ready')
  @ApiOperation({
    summary:
      'Readiness probe checking MongoDB, Redis, and RabbitMQ dependencies',
  })
  @ApiResponse({ status: 200, description: 'All dependencies are healthy' })
  @ApiResponse({
    status: 503,
    description: 'One or more dependencies are degraded',
  })
  async getReadiness(@Res() res: Response): Promise<void> {
    const [mongodbHealth, redisHealth, rabbitmqHealth] = await Promise.all([
      this.checkMongoDb(),
      this.checkRedis(),
      this.checkRabbitMq(),
    ]);

    const allHealthy =
      mongodbHealth.status === 'ok' &&
      redisHealth.status === 'ok' &&
      rabbitmqHealth.status === 'ok';

    const responseBody: HealthCheckResponse = {
      status: allHealthy ? 'ok' : 'degraded',
      service: 'product-catalog-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      dependencies: {
        mongodb: mongodbHealth,
        redis: redisHealth,
        rabbitmq: rabbitmqHealth,
      },
    };

    res
      .status(allHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json(responseBody);
  }

  private async checkMongoDb(): Promise<DependencyHealth> {
    const start = Date.now();
    const isConnected = this.mongoConnection.readyState === 1;
    const latencyMs = Date.now() - start;
    return isConnected
      ? { status: 'ok', latencyMs }
      : {
          status: 'error',
          latencyMs,
          message: `MongoDB connection readyState is ${this.mongoConnection.readyState}`,
        };
  }

  private async checkRedis(): Promise<DependencyHealth> {
    const start = Date.now();
    try {
      const healthy = await this.cache.checkHealth();
      const latencyMs = Date.now() - start;
      return healthy
        ? { status: 'ok', latencyMs }
        : { status: 'error', latencyMs, message: 'Redis ping failed' };
    } catch (err) {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async checkRabbitMq(): Promise<DependencyHealth> {
    const start = Date.now();
    const healthy = this.rabbitMqService.checkHealth();
    const latencyMs = Date.now() - start;
    return healthy
      ? { status: 'ok', latencyMs }
      : {
          status: 'error',
          latencyMs,
          message: 'RabbitMQ channel is not connected',
        };
  }
}
