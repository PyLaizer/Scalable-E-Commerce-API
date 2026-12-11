import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  RabbitMqService,
  type DependencyHealth,
  type HealthCheckResponse,
} from '@ecommerce/common';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbitMqService: RabbitMqService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe for Payment Service' })
  @ApiResponse({ status: 200, description: 'Payment Service is alive' })
  getHealth(): HealthCheckResponse {
    return {
      status: 'ok',
      service: 'payment-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Readiness probe checking PostgreSQL and RabbitMQ dependencies',
  })
  @ApiResponse({ status: 200, description: 'All dependencies are healthy' })
  @ApiResponse({
    status: 503,
    description: 'One or more dependencies are degraded',
  })
  async getReadiness(@Res() res: Response): Promise<void> {
    const [databaseHealth, rabbitmqHealth] = await Promise.all([
      this.checkDatabase(),
      this.checkRabbitMq(),
    ]);

    const allHealthy =
      databaseHealth.status === 'ok' && rabbitmqHealth.status === 'ok';
    const responseBody: HealthCheckResponse = {
      status: allHealthy ? 'ok' : 'degraded',
      service: 'payment-service',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      dependencies: {
        database: databaseHealth,
        rabbitmq: rabbitmqHealth,
      },
    };

    res
      .status(allHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json(responseBody);
  }

  private async checkDatabase(): Promise<DependencyHealth> {
    const start = Date.now();
    try {
      const healthy = await this.prisma.checkHealth();
      const latencyMs = Date.now() - start;
      return healthy
        ? { status: 'ok', latencyMs }
        : {
            status: 'error',
            latencyMs,
            message: 'PostgreSQL health query failed',
          };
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
