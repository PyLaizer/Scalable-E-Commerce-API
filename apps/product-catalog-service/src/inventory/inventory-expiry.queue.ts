import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { CATALOG_CONFIG, type CatalogConfig } from '../config/catalog.config';

export const INVENTORY_EXPIRY_QUEUE_NAME = 'inventory-reservation-expiry';

export interface ReservationExpiryJobData {
  orderId: string;
}

export type ReservationExpiryHandler = (orderId: string) => Promise<void>;

function parseRedisConnection(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const parsedPort = parsed.port ? Number.parseInt(parsed.port, 10) : 6379;
  const port = Number.isNaN(parsedPort) ? 6379 : parsedPort;

  const connection: ConnectionOptions = {
    host: parsed.hostname || 'localhost',
    port,
    maxRetriesPerRequest: null,
  };

  if (parsed.password) {
    connection.password = decodeURIComponent(parsed.password);
  }

  if (parsed.username) {
    connection.username = decodeURIComponent(parsed.username);
  }

  return connection;
}

@Injectable()
export class InventoryExpiryQueue implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(InventoryExpiryQueue.name);
  private queue: Queue<ReservationExpiryJobData> | null = null;
  private worker: Worker<ReservationExpiryJobData> | null = null;
  private expiryHandler: ReservationExpiryHandler | null = null;

  constructor(
    @Inject(CATALOG_CONFIG)
    private readonly config: CatalogConfig,
  ) {}

  registerExpiryHandler(handler: ReservationExpiryHandler): void {
    this.expiryHandler = handler;
  }

  onModuleInit(): void {
    if (this.config.nodeEnv === 'test') {
      return;
    }

    try {
      const connection = parseRedisConnection(this.config.redisUrl);

      this.queue = new Queue<ReservationExpiryJobData>(INVENTORY_EXPIRY_QUEUE_NAME, {
        connection,
      });

      this.queue.on('error', (error: Error) => {
        this.logger.warn(`BullMQ expiry queue error: ${error.message}`);
      });

      this.worker = new Worker<ReservationExpiryJobData>(
        INVENTORY_EXPIRY_QUEUE_NAME,
        async (job: Job<ReservationExpiryJobData>) => {
          if (!this.expiryHandler) {
            this.logger.warn(
              `No expiry handler registered for reservation expiry job "${job.id ?? 'unknown'}"`,
            );
            return;
          }

          await this.expiryHandler(job.data.orderId);
        },
        { connection },
      );

      this.worker.on('error', (error: Error) => {
        this.logger.warn(`BullMQ expiry worker error: ${error.message}`);
      });

      this.worker.on('failed', (job: Job<ReservationExpiryJobData> | undefined, error: Error) => {
        this.logger.error(
          `Reservation expiry job "${job?.id ?? 'unknown'}" failed: ${error.message}`,
        );
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to initialize BullMQ reservation expiry queue/worker: ${message}`,
      );
      this.queue = null;
      this.worker = null;
    }
  }

  async scheduleExpiry(orderId: string, delayMs: number): Promise<void> {
    if (this.queue === null) {
      if (this.config.nodeEnv !== 'test') {
        this.logger.warn(
          `Expiry queue unavailable; skipping expiry schedule for order "${orderId}"`,
        );
      }
      return;
    }

    try {
      await this.queue.add(
        'expire-reservation',
        { orderId },
        {
          jobId: `expire-${orderId}`,
          delay: delayMs,
          removeOnComplete: true,
          removeOnFail: 100,
        },
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to schedule reservation expiry for order "${orderId}": ${message}`,
      );
    }
  }

  async cancelExpiry(orderId: string): Promise<void> {
    if (this.queue === null) {
      return;
    }

    try {
      const job = await this.queue.getJob(`expire-${orderId}`);
      if (job) {
        await job.remove();
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to cancel reservation expiry for order "${orderId}": ${message}`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const worker = this.worker;
    const queue = this.queue;
    this.worker = null;
    this.queue = null;

    if (worker !== null) {
      try {
        await worker.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Failed to close BullMQ expiry worker cleanly: ${message}`);
      }
    }

    if (queue !== null) {
      try {
        await queue.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Failed to close BullMQ expiry queue cleanly: ${message}`);
      }
    }
  }
}
