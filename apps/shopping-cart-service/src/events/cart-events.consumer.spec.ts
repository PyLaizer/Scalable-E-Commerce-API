import type { MessageHandler, RabbitMqService } from '@ecommerce/common';
import {
  DLQ_QUEUES,
  QUEUES,
  ROUTING_KEYS,
  type DlqQueueName,
  type EventEnvelope,
  type OrderCreatedPayload,
  type QueueName,
  type RoutingKey,
} from '@ecommerce/contracts';
import type { CartConfig } from '../config/cart.config';
import type { CartRedisService } from '../redis/cart-redis.service';
import { CartEventsConsumer } from './cart-events.consumer';

interface MockRabbitMqService {
  assertQueueWithDlq: jest.Mock<
    Promise<void>,
    [QueueName, DlqQueueName, RoutingKey[]]
  >;
  consume: jest.Mock<
    Promise<void>,
    [QueueName, MessageHandler<OrderCreatedPayload>]
  >;
}

interface MockCartRedisService {
  clearCart: jest.Mock<Promise<void>, [string]>;
}

function createOrderCreatedEnvelope(
  overrides?: Partial<OrderCreatedPayload>,
): EventEnvelope<OrderCreatedPayload> {
  return {
    eventId: 'evt-1',
    eventType: ROUTING_KEYS.ORDER_CREATED,
    occurredAt: '2026-12-11T14:00:00.000Z',
    correlationId: 'corr-order-1',
    version: 1,
    payload: {
      orderId: 'order-123',
      userId: 'user-456',
      items: [
        {
          productId: 'prod-1',
          sku: 'SKU-001',
          name: 'Mechanical Keyboard',
          unitPriceCents: 12999,
          quantity: 1,
        },
      ],
      totalAmountCents: 12999,
      currency: 'USD',
      shippingAddress: '123 Main St',
      ...overrides,
    },
  };
}

describe('CartEventsConsumer', () => {
  let rabbitMqService: MockRabbitMqService;
  let cartRedisService: MockCartRedisService;

  beforeEach(() => {
    rabbitMqService = {
      assertQueueWithDlq: jest
        .fn<Promise<void>, [QueueName, DlqQueueName, RoutingKey[]]>()
        .mockResolvedValue(undefined),
      consume: jest
        .fn<Promise<void>, [QueueName, MessageHandler<OrderCreatedPayload>]>()
        .mockResolvedValue(undefined),
    };

    cartRedisService = {
      clearCart: jest
        .fn<Promise<void>, [string]>()
        .mockResolvedValue(undefined),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('handleOrderCreated clears the user cart idempotently', async () => {
    const config = {
      nodeEnv: 'development',
      catalogServiceFallbackUrl: 'http://localhost:3002',
    } as CartConfig;

    const consumer = new CartEventsConsumer(
      rabbitMqService as unknown as RabbitMqService,
      cartRedisService as unknown as CartRedisService,
      config,
    );

    const envelope = createOrderCreatedEnvelope();

    await consumer.handleOrderCreated(envelope);
    await consumer.handleOrderCreated(envelope);

    expect(cartRedisService.clearCart).toHaveBeenCalledTimes(2);
    expect(cartRedisService.clearCart).toHaveBeenNthCalledWith(1, 'user-456');
    expect(cartRedisService.clearCart).toHaveBeenNthCalledWith(2, 'user-456');
  });

  it('onModuleInit asserts queue with DLQ and subscribes when not in test mode', async () => {
    const config = {
      nodeEnv: 'development',
      catalogServiceFallbackUrl: 'http://localhost:3002',
    } as CartConfig;

    const consumer = new CartEventsConsumer(
      rabbitMqService as unknown as RabbitMqService,
      cartRedisService as unknown as CartRedisService,
      config,
    );

    await consumer.onModuleInit();

    expect(rabbitMqService.assertQueueWithDlq).toHaveBeenCalledWith(
      QUEUES.CART_EVENTS,
      DLQ_QUEUES.CART_EVENTS_DLQ,
      [ROUTING_KEYS.ORDER_CREATED],
    );
    expect(rabbitMqService.consume).toHaveBeenCalledTimes(1);
    expect(rabbitMqService.consume.mock.calls[0]?.[0]).toBe(QUEUES.CART_EVENTS);

    const registeredHandler = rabbitMqService.consume.mock.calls[0]?.[1];
    expect(typeof registeredHandler).toBe('function');

    if (registeredHandler) {
      await registeredHandler(createOrderCreatedEnvelope({ userId: 'user-789' }));
    }

    expect(cartRedisService.clearCart).toHaveBeenCalledWith('user-789');
  });

  it('onModuleInit skips RabbitMQ setup when nodeEnv is test', async () => {
    const config = {
      nodeEnv: 'test',
      catalogServiceFallbackUrl: 'http://localhost:3002',
    } as CartConfig;

    const consumer = new CartEventsConsumer(
      rabbitMqService as unknown as RabbitMqService,
      cartRedisService as unknown as CartRedisService,
      config,
    );

    await consumer.onModuleInit();

    expect(rabbitMqService.assertQueueWithDlq).not.toHaveBeenCalled();
    expect(rabbitMqService.consume).not.toHaveBeenCalled();
  });

  it('onModuleInit logs a warning and does not throw when RabbitMQ is unreachable', async () => {
    rabbitMqService.assertQueueWithDlq.mockRejectedValueOnce(
      new Error('RabbitMQ channel is not connected'),
    );

    const config = {
      nodeEnv: 'development',
      catalogServiceFallbackUrl: 'http://localhost:3002',
    } as CartConfig;

    const consumer = new CartEventsConsumer(
      rabbitMqService as unknown as RabbitMqService,
      cartRedisService as unknown as CartRedisService,
      config,
    );

    await expect(consumer.onModuleInit()).resolves.toBeUndefined();
    expect(rabbitMqService.consume).not.toHaveBeenCalled();
  });
});
