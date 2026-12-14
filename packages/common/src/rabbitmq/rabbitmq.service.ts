import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import * as amqplib from 'amqplib';
import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import {
  EXCHANGES,
  type DlqQueueName,
  type EventEnvelope,
  type QueueName,
  type RoutingKey,
} from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import {
  RABBITMQ_MODULE_OPTIONS,
  type MessageHandler,
  type RabbitMqModuleOptions,
} from './rabbitmq.types';

const DEFAULT_PREFETCH = 10;
const DEFAULT_MAX_CONNECT_ATTEMPTS = 5;
const DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5000;

@Injectable()
export class RabbitMqService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RabbitMqService.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;

  constructor(
    @Inject(RABBITMQ_MODULE_OPTIONS)
    private readonly options: RabbitMqModuleOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    const maxAttempts = Math.max(
      1,
      this.options.maxConnectAttempts ?? DEFAULT_MAX_CONNECT_ATTEMPTS,
    );
    const initialDelayMs = Math.max(
      0,
      this.options.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_DELAY_MS,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.connect();
        return;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= maxAttempts) {
          this.logger.warn(
            `Failed to connect to RabbitMQ for service "${this.options.serviceName}" after ${maxAttempts} attempt(s): ${message}`,
          );
          return;
        }

        const delayMs = Math.min(
          initialDelayMs * 2 ** (attempt - 1),
          MAX_RETRY_DELAY_MS,
        );
        this.logger.warn(
          `RabbitMQ connection attempt ${attempt}/${maxAttempts} failed for "${this.options.serviceName}" (${message}); retrying in ${delayMs}ms`,
        );
        if (delayMs > 0) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, delayMs);
          });
        }
      }
    }
  }

  async connect(): Promise<void> {
    if (this.connection !== null && this.channel !== null) {
      return;
    }

    const connection = await amqplib.connect(this.options.url);
    const channel = await connection.createChannel();

    await channel.prefetch(this.options.prefetch ?? DEFAULT_PREFETCH);
    await channel.assertExchange(EXCHANGES.ECOMMERCE_EVENTS, 'topic', {
      durable: true,
    });
    await channel.assertExchange(EXCHANGES.ECOMMERCE_DLX, 'topic', {
      durable: true,
    });

    connection.on('error', (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`RabbitMQ connection error: ${message}`);
      if (this.connection === connection) {
        this.connection = null;
        this.channel = null;
      }
    });

    connection.on('close', () => {
      if (this.connection === connection) {
        this.connection = null;
        this.channel = null;
      }
    });

    channel.on('error', (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`RabbitMQ channel error: ${message}`);
      if (this.channel === channel) {
        this.channel = null;
      }
    });

    channel.on('close', () => {
      if (this.channel === channel) {
        this.channel = null;
      }
    });

    this.connection = connection;
    this.channel = channel;
  }

  async onApplicationShutdown(): Promise<void> {
    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    if (channel !== null) {
      try {
        await channel.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Failed to close RabbitMQ channel cleanly: ${message}`);
      }
    }

    if (connection !== null) {
      try {
        await connection.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Failed to close RabbitMQ connection cleanly: ${message}`);
      }
    }
  }

  checkHealth(): boolean {
    return this.connection !== null && this.channel !== null;
  }

  async publish<T>(
    routingKey: RoutingKey,
    payload: T,
    correlationId?: string,
  ): Promise<boolean> {
    const resolvedCorrelationId = correlationId ?? randomUUID();
    const envelope: EventEnvelope<T> = {
      eventId: randomUUID(),
      eventType: routingKey,
      occurredAt: new Date().toISOString(),
      correlationId: resolvedCorrelationId,
      version: 1,
      payload,
    };

    if (this.channel === null) {
      try {
        await this.connect();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `RabbitMQ unavailable; skipping publish for "${routingKey}": ${message}`,
        );
        return false;
      }
    }

    if (this.channel === null) {
      this.logger.warn(`RabbitMQ channel unavailable; skipping publish for "${routingKey}"`);
      return false;
    }

    try {
      const content = Buffer.from(JSON.stringify(envelope), 'utf-8');
      return this.channel.publish(EXCHANGES.ECOMMERCE_EVENTS, routingKey, content, {
        persistent: true,
        contentType: 'application/json',
        messageId: envelope.eventId,
        correlationId: envelope.correlationId,
        headers: {
          [CORRELATION_ID_HEADER]: envelope.correlationId,
          'x-source-service': this.options.serviceName,
        },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to publish message "${routingKey}" to RabbitMQ: ${message}`);
      return false;
    }
  }

  async assertQueueWithDlq(
    queueName: QueueName,
    dlqName: DlqQueueName,
    routingKeys: RoutingKey[],
  ): Promise<void> {
    const channel = this.requireChannel();

    await channel.assertQueue(dlqName, { durable: true });
    await channel.bindQueue(dlqName, EXCHANGES.ECOMMERCE_DLX, dlqName);

    await channel.assertQueue(queueName, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': EXCHANGES.ECOMMERCE_DLX,
        'x-dead-letter-routing-key': dlqName,
      },
    });

    for (const routingKey of routingKeys) {
      await channel.bindQueue(queueName, EXCHANGES.ECOMMERCE_EVENTS, routingKey);
    }
  }

  async consume<T>(queueName: QueueName, handler: MessageHandler<T>): Promise<void> {
    const channel = this.requireChannel();

    await channel.consume(
      queueName,
      (msg: ConsumeMessage | null) => {
        if (msg === null) {
          return;
        }
        void this.handleMessage(channel, queueName, msg, handler);
      },
      { noAck: false },
    );
  }

  private requireChannel(): Channel {
    if (this.channel === null) {
      throw new Error(
        `RabbitMQ channel is not connected for service "${this.options.serviceName}"`,
      );
    }
    return this.channel;
  }

  private async handleMessage<T>(
    channel: Channel,
    queueName: QueueName,
    msg: ConsumeMessage,
    handler: MessageHandler<T>,
  ): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(msg.content.toString('utf-8'));
      if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('Parsed message payload is not a valid EventEnvelope object');
      }

      const envelope = parsed as EventEnvelope<T>;
      await handler(envelope);
      channel.ack(msg);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to process message on queue "${queueName}", routing to DLQ: ${message}`,
      );
      channel.nack(msg, false, false);
    }
  }
}
