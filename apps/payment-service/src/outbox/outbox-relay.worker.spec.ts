import type { RabbitMqService } from '@ecommerce/common';
import { ROUTING_KEYS } from '@ecommerce/contracts';
import type { PaymentConfig } from '../config/payment.config';
import type { PrismaService } from '../prisma/prisma.service';
import { OutboxRelayWorker } from './outbox-relay.worker';

interface MockOutboxEvent {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  correlationId: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'PUBLISHED' | 'FAILED';
  attempts: number;
  nextAttemptAt: Date;
  publishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
}

function createConfig(overrides: Partial<PaymentConfig> = {}): PaymentConfig {
  return {
    port: 3005,
    nodeEnv: 'test',
    logLevel: 'silent',
    databaseUrl: 'postgresql://postgres:postgres@localhost:5433/payments_db',
    consulHost: 'localhost',
    consulPort: 8500,
    rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
    orderServiceFallbackUrl: 'http://localhost:3004',
    paymentProviderMode: 'auto',
    activeProvider: 'MOCK',
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    outboxPollIntervalMs: 2000,
    outboxMaxAttempts: 5,
    ...overrides,
  };
}

function createOutboxEvent(
  overrides: Partial<MockOutboxEvent> = {},
): MockOutboxEvent {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'outbox-1',
    aggregateType: 'Payment',
    aggregateId: 'payment-1',
    eventType: ROUTING_KEYS.PAYMENT_SUCCEEDED,
    correlationId: 'corr-123',
    payload: { paymentId: 'payment-1', orderId: 'order-1', userId: 'user-1' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: now,
    publishedAt: null,
    lastError: null,
    createdAt: now,
    ...overrides,
  };
}

describe('OutboxRelayWorker (payment-service)', () => {
  let findManyMock: jest.Mock;
  let updateMock: jest.Mock;
  let publishMock: jest.Mock;
  let prismaMock: PrismaService;
  let rabbitMqMock: RabbitMqService;

  beforeEach(() => {
    findManyMock = jest.fn();
    updateMock = jest.fn().mockResolvedValue({});
    publishMock = jest.fn();

    prismaMock = {
      outboxEvent: {
        findMany: findManyMock,
        update: updateMock,
      },
    } as unknown as PrismaService;

    rabbitMqMock = {
      publish: publishMock,
    } as unknown as RabbitMqService;
  });

  it('marks an outbox event as PUBLISHED when RabbitMQ publish succeeds', async () => {
    const event = createOutboxEvent({ attempts: 1 });
    findManyMock.mockResolvedValue([event]);
    publishMock.mockResolvedValue(true);

    const worker = new OutboxRelayWorker(
      prismaMock,
      rabbitMqMock,
      createConfig(),
    );

    const publishedCount = await worker.processPendingEvents(20);

    expect(publishedCount).toBe(1);
    expect(publishMock).toHaveBeenCalledWith(
      ROUTING_KEYS.PAYMENT_SUCCEEDED,
      event.payload,
      event.correlationId,
    );
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: event.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: expect.any(Date),
        attempts: 2,
        lastError: null,
      },
    });
  });

  it('reschedules with exponential backoff when RabbitMQ publish returns false', async () => {
    const event = createOutboxEvent({ attempts: 2 });
    findManyMock.mockResolvedValue([event]);
    publishMock.mockResolvedValue(false);

    const worker = new OutboxRelayWorker(
      prismaMock,
      rabbitMqMock,
      createConfig({ outboxMaxAttempts: 5 }),
    );

    const before = Date.now();
    const publishedCount = await worker.processPendingEvents(20);
    const after = Date.now();

    expect(publishedCount).toBe(0);
    expect(updateMock).toHaveBeenCalledTimes(1);

    const updateArg = updateMock.mock.calls[0][0] as {
      where: { id: string };
      data: {
        attempts: number;
        nextAttemptAt: Date;
        lastError: string;
        status?: string;
      };
    };

    expect(updateArg.where).toEqual({ id: event.id });
    expect(updateArg.data.status).toBeUndefined();
    expect(updateArg.data.attempts).toBe(3);
    expect(updateArg.data.lastError).toBe('RabbitMQ publish returned false');

    const expectedBackoffMs = 8000;
    expect(updateArg.data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + expectedBackoffMs,
    );
    expect(updateArg.data.nextAttemptAt.getTime()).toBeLessThanOrEqual(
      after + expectedBackoffMs,
    );
  });

  it('reschedules with capped exponential backoff when RabbitMQ publish throws', async () => {
    const event = createOutboxEvent({ attempts: 5 });
    findManyMock.mockResolvedValue([event]);
    publishMock.mockRejectedValue(new Error('AMQP channel closed'));

    const worker = new OutboxRelayWorker(
      prismaMock,
      rabbitMqMock,
      createConfig({ outboxMaxAttempts: 10 }),
    );

    const before = Date.now();
    const publishedCount = await worker.processPendingEvents(20);
    const after = Date.now();

    expect(publishedCount).toBe(0);

    const updateArg = updateMock.mock.calls[0][0] as {
      data: { attempts: number; nextAttemptAt: Date; lastError: string };
    };

    expect(updateArg.data.attempts).toBe(6);
    expect(updateArg.data.lastError).toBe('AMQP channel closed');
    expect(updateArg.data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + 60_000,
    );
    expect(updateArg.data.nextAttemptAt.getTime()).toBeLessThanOrEqual(
      after + 60_000,
    );
  });

  it('marks an outbox event as FAILED when max attempts are reached', async () => {
    const event = createOutboxEvent({ attempts: 4 });
    findManyMock.mockResolvedValue([event]);
    publishMock.mockRejectedValue(new Error('Broker unreachable'));

    const worker = new OutboxRelayWorker(
      prismaMock,
      rabbitMqMock,
      createConfig({ outboxMaxAttempts: 5 }),
    );

    const publishedCount = await worker.processPendingEvents(20);

    expect(publishedCount).toBe(0);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: event.id },
      data: {
        status: 'FAILED',
        attempts: 5,
        lastError: 'Broker unreachable',
      },
    });
  });

  it('does not start polling interval in test environment', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const worker = new OutboxRelayWorker(
      prismaMock,
      rabbitMqMock,
      createConfig({ nodeEnv: 'test' }),
    );

    worker.onModuleInit();
    worker.onApplicationShutdown();

    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });
});
