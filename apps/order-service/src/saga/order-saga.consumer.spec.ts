import type { RabbitMqService } from '@ecommerce/common';
import {
  DLQ_QUEUES,
  QUEUES,
  ROUTING_KEYS,
  type EventEnvelope,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type RoutingKey,
  type StockReleasedPayload,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@ecommerce/contracts';
import type { OrderConfig } from '../config/order.config';
import {
  ORDER_STATUSES,
  type OrderStatusType,
} from '../domain/order-state-machine';
import type {
  OrderRecord,
  OrderRepositoryPort,
} from '../ports/order-repository.port';
import { OrderSagaConsumer } from './order-saga.consumer';

const BASE_CONFIG: OrderConfig = {
  port: 3004,
  nodeEnv: 'test',
  logLevel: 'silent',
  databaseUrl: 'postgresql://postgres:postgres@localhost:5433/orders_db',
  consulHost: 'localhost',
  consulPort: 8500,
  rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
  cartServiceFallbackUrl: 'http://localhost:3003',
  outboxPollIntervalMs: 2000,
  outboxMaxAttempts: 5,
};

function createEnvelope<T>(
  eventType: RoutingKey,
  payload: T,
): EventEnvelope<T> {
  return {
    eventId: 'evt-1',
    eventType,
    occurredAt: '2026-01-01T00:00:00.000Z',
    correlationId: 'corr-saga-1',
    version: 1,
    payload,
  };
}

function createOrderRecord(
  status: OrderStatusType = ORDER_STATUSES.STOCK_RESERVED,
): OrderRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'order-1',
    orderNumber: 'ORD-20260101-ABCDEF',
    userId: 'user-1',
    status,
    totalAmountCents: 5000,
    currency: 'USD',
    shippingAddress: {
      fullName: 'Jane Doe',
      line1: '123 Market St',
      city: 'San Francisco',
      state: 'CA',
      postalCode: '94105',
      country: 'US',
    },
    idempotencyKey: null,
    failureReason: null,
    carrier: null,
    trackingNumber: null,
    createdAt: now,
    updatedAt: now,
    items: [],
    statusHistory: [],
  };
}

describe('OrderSagaConsumer', () => {
  let consumer: OrderSagaConsumer;
  let rabbitMqService: {
    assertQueueWithDlq: jest.Mock;
    consume: jest.Mock;
  };
  let orderRepo: jest.Mocked<OrderRepositoryPort>;

  beforeEach(() => {
    rabbitMqService = {
      assertQueueWithDlq: jest.fn().mockResolvedValue(undefined),
      consume: jest.fn().mockResolvedValue(undefined),
    };

    orderRepo = {
      findById: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      listOrders: jest.fn(),
      createOrderWithOutbox: jest.fn(),
      transitionStatusWithOutbox: jest.fn(),
    };

    consumer = new OrderSagaConsumer(
      rabbitMqService as unknown as RabbitMqService,
      orderRepo,
      BASE_CONFIG,
    );
  });

  describe('onModuleInit', () => {
    it('skips RabbitMQ subscription when nodeEnv is test', async () => {
      await consumer.onModuleInit();

      expect(rabbitMqService.assertQueueWithDlq).not.toHaveBeenCalled();
      expect(rabbitMqService.consume).not.toHaveBeenCalled();
    });

    it('asserts queue with DLQ and starts consuming in non-test environments', async () => {
      const prodConsumer = new OrderSagaConsumer(
        rabbitMqService as unknown as RabbitMqService,
        orderRepo,
        { ...BASE_CONFIG, nodeEnv: 'development' },
      );

      await prodConsumer.onModuleInit();

      expect(rabbitMqService.assertQueueWithDlq).toHaveBeenCalledWith(
        QUEUES.ORDER_EVENTS,
        DLQ_QUEUES.ORDER_EVENTS_DLQ,
        [
          ROUTING_KEYS.STOCK_RESERVED,
          ROUTING_KEYS.STOCK_RESERVATION_FAILED,
          ROUTING_KEYS.PAYMENT_SUCCEEDED,
          ROUTING_KEYS.PAYMENT_FAILED,
          ROUTING_KEYS.STOCK_RELEASED,
        ],
      );
      expect(rabbitMqService.consume).toHaveBeenCalledWith(
        QUEUES.ORDER_EVENTS,
        expect.any(Function),
      );
    });
  });

  describe('handleStockReserved', () => {
    it('transitions order from PENDING to STOCK_RESERVED', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(
        createOrderRecord(ORDER_STATUSES.STOCK_RESERVED),
      );

      await consumer.handleStockReserved(
        createEnvelope<StockReservedPayload>(ROUTING_KEYS.STOCK_RESERVED, {
          orderId: 'order-1',
          reservationId: 'res-1',
          items: [{ productId: 'prod-1', sku: 'SKU-1', quantity: 2 }],
          reservedAt: '2026-01-01T00:00:00.000Z',
        }),
      );

      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: 'order-1',
        fromStatus: ORDER_STATUSES.PENDING,
        toStatus: ORDER_STATUSES.STOCK_RESERVED,
        changedBy: 'saga:inventory',
        reason: 'Stock reserved (reservation res-1)',
      });
    });

    it('handles duplicate/out-of-order events idempotently when order is not PENDING', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(null);

      await expect(
        consumer.handleStockReserved(
          createEnvelope<StockReservedPayload>(ROUTING_KEYS.STOCK_RESERVED, {
            orderId: 'order-1',
            reservationId: 'res-1',
            items: [],
            reservedAt: '2026-01-01T00:00:00.000Z',
          }),
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe('handleStockReservationFailed', () => {
    it('transitions order from PENDING to FAILED with failureReason', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(
        createOrderRecord(ORDER_STATUSES.FAILED),
      );

      await consumer.handleStockReservationFailed(
        createEnvelope<StockReservationFailedPayload>(
          ROUTING_KEYS.STOCK_RESERVATION_FAILED,
          {
            orderId: 'order-1',
            reason: 'Insufficient stock for SKU-1',
            failedItems: [
              {
                productId: 'prod-1',
                sku: 'SKU-1',
                requestedQuantity: 5,
                availableQuantity: 2,
              },
            ],
          },
        ),
      );

      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: 'order-1',
        fromStatus: ORDER_STATUSES.PENDING,
        toStatus: ORDER_STATUSES.FAILED,
        changedBy: 'saga:inventory',
        reason: 'Stock reservation failed: Insufficient stock for SKU-1',
        failureReason: 'Insufficient stock for SKU-1',
      });
    });
  });

  describe('handlePaymentSucceeded', () => {
    it('transitions order from STOCK_RESERVED to PAID', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(
        createOrderRecord(ORDER_STATUSES.PAID),
      );

      await consumer.handlePaymentSucceeded(
        createEnvelope<PaymentSucceededPayload>(ROUTING_KEYS.PAYMENT_SUCCEEDED, {
          paymentId: 'pay-1',
          orderId: 'order-1',
          userId: 'user-1',
          amountCents: 5000,
          currency: 'USD',
          providerReference: 'pi_123',
          paidAt: '2026-01-01T00:01:00.000Z',
        }),
      );

      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: 'order-1',
        fromStatus: ORDER_STATUSES.STOCK_RESERVED,
        toStatus: ORDER_STATUSES.PAID,
        changedBy: 'saga:payment',
        reason: 'Payment succeeded (payment pay-1)',
      });
    });

    it('ignores duplicate payment succeeded event idempotently', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(null);

      await expect(
        consumer.handlePaymentSucceeded(
          createEnvelope<PaymentSucceededPayload>(ROUTING_KEYS.PAYMENT_SUCCEEDED, {
            paymentId: 'pay-1',
            orderId: 'order-1',
            userId: 'user-1',
            amountCents: 5000,
            currency: 'USD',
            providerReference: 'pi_123',
            paidAt: '2026-01-01T00:01:00.000Z',
          }),
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe('handlePaymentFailed', () => {
    it('transitions order from STOCK_RESERVED to FAILED with failureReason', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(
        createOrderRecord(ORDER_STATUSES.FAILED),
      );

      await consumer.handlePaymentFailed(
        createEnvelope<PaymentFailedPayload>(ROUTING_KEYS.PAYMENT_FAILED, {
          paymentId: 'pay-2',
          orderId: 'order-1',
          userId: 'user-1',
          amountCents: 5000,
          currency: 'USD',
          reason: 'Card declined',
          failedAt: '2026-01-01T00:01:00.000Z',
        }),
      );

      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: 'order-1',
        fromStatus: ORDER_STATUSES.STOCK_RESERVED,
        toStatus: ORDER_STATUSES.FAILED,
        changedBy: 'saga:payment',
        reason: 'Payment failed: Card declined',
        failureReason: 'Card declined',
      });
    });
  });

  describe('handleStockReleased', () => {
    it('transitions order from STOCK_RESERVED to CANCELLED when reason indicates expiration', async () => {
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(
        createOrderRecord(ORDER_STATUSES.CANCELLED),
      );

      await consumer.handleStockReleased(
        createEnvelope<StockReleasedPayload>(ROUTING_KEYS.STOCK_RELEASED, {
          orderId: 'order-1',
          reservationId: 'res-1',
          reason: 'Reservation EXPIRED after TTL',
          releasedAt: '2026-01-01T00:15:00.000Z',
        }),
      );

      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: 'order-1',
        fromStatus: ORDER_STATUSES.STOCK_RESERVED,
        toStatus: ORDER_STATUSES.CANCELLED,
        changedBy: 'saga:inventory',
        reason: 'Stock reservation expired before payment',
      });
    });

    it('ignores stock released events whose reason is not an expiration', async () => {
      await consumer.handleStockReleased(
        createEnvelope<StockReleasedPayload>(ROUTING_KEYS.STOCK_RELEASED, {
          orderId: 'order-1',
          reservationId: 'res-1',
          reason: 'Order cancelled by customer',
          releasedAt: '2026-01-01T00:05:00.000Z',
        }),
      );

      expect(orderRepo.transitionStatusWithOutbox).not.toHaveBeenCalled();
    });
  });
});
