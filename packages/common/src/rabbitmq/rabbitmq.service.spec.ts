import { Logger } from '@nestjs/common';
import * as amqplib from 'amqplib';
import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import {
  DLQ_QUEUES,
  EXCHANGES,
  QUEUES,
  ROUTING_KEYS,
  type EventEnvelope,
  type OrderCreatedPayload,
} from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { RabbitMqService } from './rabbitmq.service';
import type { RabbitMqModuleOptions } from './rabbitmq.types';

jest.mock('amqplib', () => ({
  connect: jest.fn(),
}));

type EventListener = (...args: unknown[]) => void;

interface MockChannel {
  prefetch: jest.Mock<Promise<void>, [number]>;
  assertExchange: jest.Mock<Promise<{ exchange: string }>, [string, string, Record<string, unknown>?]>;
  assertQueue: jest.Mock<Promise<{ queue: string }>, [string, Record<string, unknown>?]>;
  bindQueue: jest.Mock<Promise<Record<string, never>>, [string, string, string]>;
  publish: jest.Mock<boolean, [string, string, Buffer, Record<string, unknown>?]>;
  consume: jest.Mock<
    Promise<{ consumerTag: string }>,
    [string, (msg: ConsumeMessage | null) => void, Record<string, unknown>?]
  >;
  ack: jest.Mock<void, [ConsumeMessage]>;
  nack: jest.Mock<void, [ConsumeMessage, boolean?, boolean?]>;
  close: jest.Mock<Promise<void>, []>;
  on: jest.Mock<MockChannel, [string, EventListener]>;
  emitEvent: (event: string, ...args: unknown[]) => void;
}

interface MockConnection {
  createChannel: jest.Mock<Promise<Channel>, []>;
  close: jest.Mock<Promise<void>, []>;
  on: jest.Mock<MockConnection, [string, EventListener]>;
  emitEvent: (event: string, ...args: unknown[]) => void;
}

function createMockChannel(): MockChannel {
  const listeners = new Map<string, EventListener[]>();

  const mockChannel: MockChannel = {
    prefetch: jest.fn<Promise<void>, [number]>().mockResolvedValue(undefined),
    assertExchange: jest
      .fn<Promise<{ exchange: string }>, [string, string, Record<string, unknown>?]>()
      .mockResolvedValue({ exchange: '' }),
    assertQueue: jest
      .fn<Promise<{ queue: string }>, [string, Record<string, unknown>?]>()
      .mockResolvedValue({ queue: '' }),
    bindQueue: jest
      .fn<Promise<Record<string, never>>, [string, string, string]>()
      .mockResolvedValue({}),
    publish: jest
      .fn<boolean, [string, string, Buffer, Record<string, unknown>?]>()
      .mockReturnValue(true),
    consume: jest
      .fn<
        Promise<{ consumerTag: string }>,
        [string, (msg: ConsumeMessage | null) => void, Record<string, unknown>?]
      >()
      .mockResolvedValue({ consumerTag: 'tag-1' }),
    ack: jest.fn<void, [ConsumeMessage]>(),
    nack: jest.fn<void, [ConsumeMessage, boolean?, boolean?]>(),
    close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    on: jest.fn<MockChannel, [string, EventListener]>(),
    emitEvent: (event: string, ...args: unknown[]): void => {
      const registered = listeners.get(event) ?? [];
      for (const listener of registered) {
        listener(...args);
      }
    },
  };

  mockChannel.on.mockImplementation((event: string, listener: EventListener) => {
    const existing = listeners.get(event) ?? [];
    existing.push(listener);
    listeners.set(event, existing);
    return mockChannel;
  });

  return mockChannel;
}

function createMockConnection(mockChannel: MockChannel): MockConnection {
  const listeners = new Map<string, EventListener[]>();

  const mockConnection: MockConnection = {
    createChannel: jest
      .fn<Promise<Channel>, []>()
      .mockResolvedValue(mockChannel as unknown as Channel),
    close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    on: jest.fn<MockConnection, [string, EventListener]>(),
    emitEvent: (event: string, ...args: unknown[]): void => {
      const registered = listeners.get(event) ?? [];
      for (const listener of registered) {
        listener(...args);
      }
    },
  };

  mockConnection.on.mockImplementation((event: string, listener: EventListener) => {
    const existing = listeners.get(event) ?? [];
    existing.push(listener);
    listeners.set(event, existing);
    return mockConnection;
  });

  return mockConnection;
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

describe('RabbitMqService', () => {
  const baseOptions: RabbitMqModuleOptions = {
    url: 'amqp://guest:guest@localhost:5672',
    serviceName: 'order-service',
    prefetch: 20,
  };

  const connectMock = amqplib.connect as unknown as jest.Mock<
    Promise<ChannelModel>,
    [string]
  >;
  let mockChannel: MockChannel;
  let mockConnection: MockConnection;

  beforeEach(() => {
    jest.clearAllMocks();
    mockChannel = createMockChannel();
    mockConnection = createMockConnection(mockChannel);
    connectMock.mockResolvedValue(mockConnection as unknown as ChannelModel);

    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('connect', () => {
    it('connects to RabbitMQ, sets prefetch, and asserts both ECOMMERCE_EVENTS and ECOMMERCE_DLX exchanges', async () => {
      const service = new RabbitMqService(baseOptions);

      await service.connect();

      expect(connectMock).toHaveBeenCalledWith(baseOptions.url);
      expect(mockConnection.createChannel).toHaveBeenCalledTimes(1);
      expect(mockChannel.prefetch).toHaveBeenCalledWith(20);
      expect(mockChannel.assertExchange).toHaveBeenCalledWith(
        EXCHANGES.ECOMMERCE_EVENTS,
        'topic',
        { durable: true },
      );
      expect(mockChannel.assertExchange).toHaveBeenCalledWith(
        EXCHANGES.ECOMMERCE_DLX,
        'topic',
        { durable: true },
      );
    });

    it('uses default prefetch of 10 when prefetch option is omitted', async () => {
      const service = new RabbitMqService({
        url: baseOptions.url,
        serviceName: baseOptions.serviceName,
      });

      await service.connect();

      expect(mockChannel.prefetch).toHaveBeenCalledWith(10);
    });

    it('does not throw during onModuleInit when RabbitMQ is unreachable after retries', async () => {
      connectMock.mockRejectedValue(new Error('ECONNREFUSED'));
      const service = new RabbitMqService({
        ...baseOptions,
        maxConnectAttempts: 3,
        initialRetryDelayMs: 0,
      });

      await expect(service.onModuleInit()).resolves.toBeUndefined();
      expect(connectMock).toHaveBeenCalledTimes(3);
      expect(service.checkHealth()).toBe(false);
    });

    it('retries during onModuleInit and connects when RabbitMQ becomes available', async () => {
      connectMock
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockResolvedValueOnce(mockConnection as unknown as ChannelModel);

      const service = new RabbitMqService({
        ...baseOptions,
        maxConnectAttempts: 4,
        initialRetryDelayMs: 0,
      });

      await expect(service.onModuleInit()).resolves.toBeUndefined();
      expect(connectMock).toHaveBeenCalledTimes(3);
      expect(service.checkHealth()).toBe(true);
    });
  });

  describe('publish', () => {
    it('wraps payload in EventEnvelope, sets persistent and correlationId headers, and returns true', async () => {
      const service = new RabbitMqService(baseOptions);
      await service.connect();

      const payload: OrderCreatedPayload = {
        orderId: 'order-123',
        userId: 'user-456',
        items: [
          {
            productId: 'prod-1',
            sku: 'SKU-1',
            name: 'Mechanical Keyboard',
            unitPriceCents: 12000,
            quantity: 1,
          },
        ],
        totalAmountCents: 12000,
        currency: 'USD',
        shippingAddress: '123 Main St',
      };

      const published = await service.publish(
        ROUTING_KEYS.ORDER_CREATED,
        payload,
        'corr-abc-123',
      );

      expect(published).toBe(true);
      expect(mockChannel.publish).toHaveBeenCalledTimes(1);

      const [exchange, routingKey, buffer, publishOptions] =
        mockChannel.publish.mock.calls[0];
      expect(exchange).toBe(EXCHANGES.ECOMMERCE_EVENTS);
      expect(routingKey).toBe(ROUTING_KEYS.ORDER_CREATED);

      const envelope = JSON.parse(
        buffer.toString('utf-8'),
      ) as EventEnvelope<OrderCreatedPayload>;
      expect(envelope).toEqual({
        eventId: expect.any(String),
        eventType: ROUTING_KEYS.ORDER_CREATED,
        occurredAt: expect.any(String),
        correlationId: 'corr-abc-123',
        version: 1,
        payload,
      });

      expect(publishOptions).toEqual({
        persistent: true,
        contentType: 'application/json',
        messageId: envelope.eventId,
        correlationId: 'corr-abc-123',
        headers: {
          [CORRELATION_ID_HEADER]: 'corr-abc-123',
          'x-source-service': 'order-service',
        },
      });
    });

    it('returns false gracefully when RabbitMQ is unreachable', async () => {
      connectMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const service = new RabbitMqService(baseOptions);

      const published = await service.publish(ROUTING_KEYS.ORDER_CREATED, {
        orderId: 'order-999',
      });

      expect(published).toBe(false);
    });
  });

  describe('assertQueueWithDlq', () => {
    it('asserts DLQ, binds DLQ to DLX, asserts main queue with DLX args, and binds routing keys', async () => {
      const service = new RabbitMqService(baseOptions);
      await service.connect();

      await service.assertQueueWithDlq(
        QUEUES.ORDER_EVENTS,
        DLQ_QUEUES.ORDER_EVENTS_DLQ,
        [ROUTING_KEYS.PAYMENT_SUCCEEDED, ROUTING_KEYS.PAYMENT_FAILED],
      );

      expect(mockChannel.assertQueue).toHaveBeenNthCalledWith(
        1,
        DLQ_QUEUES.ORDER_EVENTS_DLQ,
        { durable: true },
      );
      expect(mockChannel.bindQueue).toHaveBeenNthCalledWith(
        1,
        DLQ_QUEUES.ORDER_EVENTS_DLQ,
        EXCHANGES.ECOMMERCE_DLX,
        DLQ_QUEUES.ORDER_EVENTS_DLQ,
      );
      expect(mockChannel.assertQueue).toHaveBeenNthCalledWith(2, QUEUES.ORDER_EVENTS, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': EXCHANGES.ECOMMERCE_DLX,
          'x-dead-letter-routing-key': DLQ_QUEUES.ORDER_EVENTS_DLQ,
        },
      });
      expect(mockChannel.bindQueue).toHaveBeenNthCalledWith(
        2,
        QUEUES.ORDER_EVENTS,
        EXCHANGES.ECOMMERCE_EVENTS,
        ROUTING_KEYS.PAYMENT_SUCCEEDED,
      );
      expect(mockChannel.bindQueue).toHaveBeenNthCalledWith(
        3,
        QUEUES.ORDER_EVENTS,
        EXCHANGES.ECOMMERCE_EVENTS,
        ROUTING_KEYS.PAYMENT_FAILED,
      );
    });

    it('throws when channel is not connected', async () => {
      const service = new RabbitMqService(baseOptions);

      await expect(
        service.assertQueueWithDlq(QUEUES.ORDER_EVENTS, DLQ_QUEUES.ORDER_EVENTS_DLQ, [
          ROUTING_KEYS.ORDER_CREATED,
        ]),
      ).rejects.toThrow('RabbitMQ channel is not connected');
    });
  });

  describe('consume', () => {
    it('acks message when handler succeeds', async () => {
      const service = new RabbitMqService(baseOptions);
      await service.connect();

      const handler = jest.fn<Promise<void>, [EventEnvelope<{ orderId: string }>]>().mockResolvedValue(undefined);
      await service.consume(QUEUES.ORDER_EVENTS, handler);

      expect(mockChannel.consume).toHaveBeenCalledWith(
        QUEUES.ORDER_EVENTS,
        expect.any(Function),
        { noAck: false },
      );

      const consumerCallback = mockChannel.consume.mock.calls[0][1];
      const envelope: EventEnvelope<{ orderId: string }> = {
        eventId: 'evt-1',
        eventType: ROUTING_KEYS.ORDER_CREATED,
        occurredAt: '2026-12-05T09:00:00.000Z',
        correlationId: 'corr-1',
        version: 1,
        payload: { orderId: 'order-1' },
      };

      const msg = {
        content: Buffer.from(JSON.stringify(envelope), 'utf-8'),
      } as unknown as ConsumeMessage;

      consumerCallback(msg);
      await flushAsync();

      expect(handler).toHaveBeenCalledWith(envelope);
      expect(mockChannel.ack).toHaveBeenCalledWith(msg);
      expect(mockChannel.nack).not.toHaveBeenCalled();
    });

    it('nacks with requeue=false when handler throws an error', async () => {
      const service = new RabbitMqService(baseOptions);
      await service.connect();

      const handler = jest
        .fn<Promise<void>, [EventEnvelope<{ orderId: string }>]>()
        .mockRejectedValue(new Error('Database failure'));
      await service.consume(QUEUES.ORDER_EVENTS, handler);

      const consumerCallback = mockChannel.consume.mock.calls[0][1];
      const envelope: EventEnvelope<{ orderId: string }> = {
        eventId: 'evt-2',
        eventType: ROUTING_KEYS.ORDER_CREATED,
        occurredAt: '2026-12-05T09:00:00.000Z',
        correlationId: 'corr-2',
        version: 1,
        payload: { orderId: 'order-2' },
      };

      const msg = {
        content: Buffer.from(JSON.stringify(envelope), 'utf-8'),
      } as unknown as ConsumeMessage;

      consumerCallback(msg);
      await flushAsync();

      expect(handler).toHaveBeenCalledWith(envelope);
      expect(mockChannel.ack).not.toHaveBeenCalled();
      expect(mockChannel.nack).toHaveBeenCalledWith(msg, false, false);
    });

    it('nacks with requeue=false when message content is invalid JSON', async () => {
      const service = new RabbitMqService(baseOptions);
      await service.connect();

      const handler = jest.fn<Promise<void>, [EventEnvelope<unknown>]>().mockResolvedValue(undefined);
      await service.consume(QUEUES.ORDER_EVENTS, handler);

      const consumerCallback = mockChannel.consume.mock.calls[0][1];
      const msg = {
        content: Buffer.from('{invalid-json', 'utf-8'),
      } as unknown as ConsumeMessage;

      consumerCallback(msg);
      await flushAsync();

      expect(handler).not.toHaveBeenCalled();
      expect(mockChannel.ack).not.toHaveBeenCalled();
      expect(mockChannel.nack).toHaveBeenCalledWith(msg, false, false);
    });
  });

  describe('checkHealth and shutdown', () => {
    it('returns true when connected and false after shutdown', async () => {
      const service = new RabbitMqService(baseOptions);

      expect(service.checkHealth()).toBe(false);

      await service.connect();
      expect(service.checkHealth()).toBe(true);

      await service.onApplicationShutdown();
      expect(mockChannel.close).toHaveBeenCalledTimes(1);
      expect(mockConnection.close).toHaveBeenCalledTimes(1);
      expect(service.checkHealth()).toBe(false);
    });

    it('returns false after connection close event fires', async () => {
      const service = new RabbitMqService(baseOptions);

      await service.connect();
      expect(service.checkHealth()).toBe(true);

      mockConnection.emitEvent('close');
      expect(service.checkHealth()).toBe(false);
    });
  });
});
