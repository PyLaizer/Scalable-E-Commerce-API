import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  RabbitMqService,
  type DependencyHealth,
  type HealthCheckResponse,
} from '@ecommerce/common';
import { RedisStateAdapter } from '../adapters/redis-state.adapter';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    private readonly redisState: RedisStateAdapter,
    private readonly rabbitMqService: RabbitMqService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe for Notification Service' })
  @ApiResponse({ status: 200, description: 'Notification Service is alive' })
  getHealth(): HealthCheckResponse {
    return {
      status: 'ok',
      service: 'notification-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Readiness probe checking Redis and RabbitMQ dependencies',
  })
  @ApiResponse({ status: 200, description: 'All dependencies are healthy' })
  @ApiResponse({
    status: 503,
    description: 'One or more dependencies are degraded',
  })
  async getReadiness(@Res() res: Response): Promise<void> {
    const [redisHealth, rabbitmqHealth] = await Promise.all([
      this.checkRedis(),
      this.checkRabbitMq(),
    ]);

    const allHealthy =
      redisHealth.status === 'ok' && rabbitmqHealth.status === 'ok';
    const responseBody: HealthCheckResponse = {
      status: allHealthy ? 'ok' : 'degraded',
      service: 'notification-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      dependencies: {
        redis: redisHealth,
        rabbitmq: rabbitmqHealth,
      },
    };

    res
      .status(allHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json(responseBody);
  }

  private async checkRedis(): Promise<DependencyHealth> {
    const start = Date.now();
    try {
      const healthy = await this.redisState.checkHealth();
      const latencyMs = Date.now() - start;
      return healthy
        ? { status: 'ok', latencyMs }
        : { status: 'error', latencyMs, message: 'Redis PING check failed' };
    } catch (err: unknown) {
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
