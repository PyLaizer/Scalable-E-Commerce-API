import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import type Redis from 'ioredis';
import {
  ConsulService,
  type DependencyHealth,
  type HealthCheckResponse,
} from '@ecommerce/common';
import { Public } from '../auth/public.decorator';
import { REDIS_CLIENT } from '../redis/redis.module';

@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly consulService: ConsulService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe for API Gateway' })
  @ApiResponse({ status: 200, description: 'API Gateway is alive' })
  getHealth(): HealthCheckResponse {
    return {
      status: 'ok',
      service: 'api-gateway',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe checking Redis and Consul dependencies' })
  @ApiResponse({ status: 200, description: 'All dependencies are healthy' })
  @ApiResponse({ status: 503, description: 'One or more dependencies are degraded' })
  async getReadiness(@Res() res: Response): Promise<void> {
    const [redisHealth, consulHealth] = await Promise.all([
      this.checkRedis(),
      this.checkConsul(),
    ]);

    const allHealthy = redisHealth.status === 'ok' && consulHealth.status === 'ok';
    const responseBody: HealthCheckResponse = {
      status: allHealthy ? 'ok' : 'degraded',
      service: 'api-gateway',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      dependencies: {
        redis: redisHealth,
        consul: consulHealth,
      },
    };

    res
      .status(allHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json(responseBody);
  }

  private async checkRedis(): Promise<DependencyHealth> {
    const start = Date.now();
    try {
      const pong = await this.redis.ping();
      const latencyMs = Date.now() - start;
      return pong === 'PONG'
        ? { status: 'ok', latencyMs }
        : { status: 'degraded', latencyMs, message: `Unexpected PING response: ${pong}` };
    } catch (err) {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async checkConsul(): Promise<DependencyHealth> {
    const start = Date.now();
    try {
      const healthy = await this.consulService.checkHealth();
      const latencyMs = Date.now() - start;
      return healthy
        ? { status: 'ok', latencyMs }
        : { status: 'error', latencyMs, message: 'Consul leader check failed' };
    } catch (err) {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
