import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { RabbitMqService } from '@ecommerce/common';
import type { RoutingKey } from '@ecommerce/contracts';
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import { PrismaService } from '../prisma/prisma.service';

const MAX_BACKOFF_MS = 60_000;

@Injectable()
export class OutboxRelayWorker
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelayWorker.name);
  private pollTimer: NodeJS.Timeout | null = null;
  private isPolling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbitMqService: RabbitMqService,
    @Inject(PAYMENT_CONFIG)
    private readonly config: PaymentConfig,
  ) {}

  onModuleInit(): void {
    if (this.config.nodeEnv === 'test') {
      return;
    }

    this.pollTimer = setInterval(() => {
      void this.pollSafely();
    }, this.config.outboxPollIntervalMs);
    this.pollTimer.unref();

    this.logger.log(
      `Outbox relay worker started (pollIntervalMs=${this.config.outboxPollIntervalMs}, maxAttempts=${this.config.outboxMaxAttempts})`,
    );
  }

  onApplicationShutdown(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
      this.logger.log('Outbox relay worker stopped');
    }
  }

  async processPendingEvents(batchSize = 20): Promise<number> {
    const now = new Date();
    const events = await this.prisma.outboxEvent.findMany({
      where: {
        status: 'PENDING',
        nextAttemptAt: { lte: now },
      },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });

    let publishedCount = 0;

    for (const event of events) {
      let published = false;
      let lastError: string | null = null;

      try {
        published = await this.rabbitMqService.publish(
          event.eventType as RoutingKey,
          event.payload,
          event.correlationId,
        );
        if (!published) {
          lastError = 'RabbitMQ publish returned false';
        }
      } catch (error: unknown) {
        lastError = error instanceof Error ? error.message : String(error);
      }

      const nextAttempts = event.attempts + 1;

      if (published) {
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            attempts: nextAttempts,
            lastError: null,
          },
        });
        publishedCount += 1;
        continue;
      }

      if (nextAttempts >= this.config.outboxMaxAttempts) {
        this.logger.error(
          `Outbox event "${event.id}" (${event.eventType}) exceeded max attempts (${this.config.outboxMaxAttempts}); marking FAILED: ${lastError ?? 'unknown error'}`,
        );
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'FAILED',
            attempts: nextAttempts,
            lastError: lastError ?? 'Max publish attempts reached',
          },
        });
      } else {
        const backoffMs = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** nextAttempts);
        const nextAttemptAt = new Date(Date.now() + backoffMs);
        this.logger.warn(
          `Outbox event "${event.id}" (${event.eventType}) failed attempt ${nextAttempts}/${this.config.outboxMaxAttempts}; retrying in ${backoffMs}ms: ${lastError ?? 'unknown error'}`,
        );
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            attempts: nextAttempts,
            nextAttemptAt,
            lastError: lastError ?? 'Publish failed',
          },
        });
      }
    }

    return publishedCount;
  }

  private async pollSafely(): Promise<void> {
    if (this.isPolling) {
      return;
    }

    this.isPolling = true;
    try {
      await this.processPendingEvents();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Outbox relay poll cycle failed: ${message}`);
    } finally {
      this.isPolling = false;
    }
  }
}
