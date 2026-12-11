import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RabbitMqService } from '@ecommerce/common';
import {
  DLQ_QUEUES,
  QUEUES,
  ROUTING_KEYS,
  type EventEnvelope,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type StockReleasedPayload,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@ecommerce/contracts';
import { ORDER_CONFIG, type OrderConfig } from '../config/order.config';
import { ORDER_STATUSES } from '../domain/order-state-machine';
import {
  ORDER_REPOSITORY_PORT,
  type OrderRepositoryPort,
} from '../ports/order-repository.port';

@Injectable()
export class OrderSagaConsumer implements OnModuleInit {
  private readonly logger = new Logger(OrderSagaConsumer.name);

  constructor(
    private readonly rabbitMqService: RabbitMqService,
    @Inject(ORDER_REPOSITORY_PORT)
    private readonly orderRepo: OrderRepositoryPort,
    @Inject(ORDER_CONFIG)
    private readonly config: OrderConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.nodeEnv === 'test') {
      return;
    }

    try {
      await this.rabbitMqService.assertQueueWithDlq(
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

      await this.rabbitMqService.consume<unknown>(
        QUEUES.ORDER_EVENTS,
        async (envelope) => {
          await this.dispatchEvent(envelope);
        },
      );

      this.logger.log(
        `Subscribed to RabbitMQ queue "${QUEUES.ORDER_EVENTS}" for checkout saga events`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to initialize checkout saga consumer on queue "${QUEUES.ORDER_EVENTS}": ${message}`,
      );
    }
  }

  async handleStockReserved(
    envelope: EventEnvelope<StockReservedPayload>,
  ): Promise<void> {
    const { orderId, reservationId } = envelope.payload;

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId,
      fromStatus: ORDER_STATUSES.PENDING,
      toStatus: ORDER_STATUSES.STOCK_RESERVED,
      changedBy: 'saga:inventory',
      reason: `Stock reserved (reservation ${reservationId})`,
    });

    if (!updated) {
      this.logger.debug(
        `Ignoring ${ROUTING_KEYS.STOCK_RESERVED} for order "${orderId}" (not found or no longer in ${ORDER_STATUSES.PENDING})`,
      );
    }
  }

  async handleStockReservationFailed(
    envelope: EventEnvelope<StockReservationFailedPayload>,
  ): Promise<void> {
    const { orderId, reason } = envelope.payload;

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId,
      fromStatus: ORDER_STATUSES.PENDING,
      toStatus: ORDER_STATUSES.FAILED,
      changedBy: 'saga:inventory',
      reason: `Stock reservation failed: ${reason}`,
      failureReason: reason,
    });

    if (!updated) {
      this.logger.debug(
        `Ignoring ${ROUTING_KEYS.STOCK_RESERVATION_FAILED} for order "${orderId}" (not found or no longer in ${ORDER_STATUSES.PENDING})`,
      );
    }
  }

  async handlePaymentSucceeded(
    envelope: EventEnvelope<PaymentSucceededPayload>,
  ): Promise<void> {
    const { orderId, paymentId } = envelope.payload;

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId,
      fromStatus: ORDER_STATUSES.STOCK_RESERVED,
      toStatus: ORDER_STATUSES.PAID,
      changedBy: 'saga:payment',
      reason: `Payment succeeded (payment ${paymentId})`,
    });

    if (!updated) {
      this.logger.debug(
        `Ignoring ${ROUTING_KEYS.PAYMENT_SUCCEEDED} for order "${orderId}" (not found or no longer in ${ORDER_STATUSES.STOCK_RESERVED})`,
      );
    }
  }

  async handlePaymentFailed(
    envelope: EventEnvelope<PaymentFailedPayload>,
  ): Promise<void> {
    const { orderId, reason } = envelope.payload;

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId,
      fromStatus: ORDER_STATUSES.STOCK_RESERVED,
      toStatus: ORDER_STATUSES.FAILED,
      changedBy: 'saga:payment',
      reason: `Payment failed: ${reason}`,
      failureReason: reason,
    });

    if (!updated) {
      this.logger.debug(
        `Ignoring ${ROUTING_KEYS.PAYMENT_FAILED} for order "${orderId}" (not found or no longer in ${ORDER_STATUSES.STOCK_RESERVED})`,
      );
    }
  }

  async handleStockReleased(
    envelope: EventEnvelope<StockReleasedPayload>,
  ): Promise<void> {
    const { orderId, reason } = envelope.payload;

    if (!reason.toLowerCase().includes('expired')) {
      this.logger.debug(
        `Ignoring ${ROUTING_KEYS.STOCK_RELEASED} for order "${orderId}" (reason "${reason}" is not an expiration)`,
      );
      return;
    }

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId,
      fromStatus: ORDER_STATUSES.STOCK_RESERVED,
      toStatus: ORDER_STATUSES.CANCELLED,
      changedBy: 'saga:inventory',
      reason: 'Stock reservation expired before payment',
    });

    if (!updated) {
      this.logger.debug(
        `Ignoring expired ${ROUTING_KEYS.STOCK_RELEASED} for order "${orderId}" (not found or no longer in ${ORDER_STATUSES.STOCK_RESERVED})`,
      );
    }
  }

  private async dispatchEvent(envelope: EventEnvelope<unknown>): Promise<void> {
    switch (envelope.eventType) {
      case ROUTING_KEYS.STOCK_RESERVED:
        await this.handleStockReserved(
          envelope as EventEnvelope<StockReservedPayload>,
        );
        return;
      case ROUTING_KEYS.STOCK_RESERVATION_FAILED:
        await this.handleStockReservationFailed(
          envelope as EventEnvelope<StockReservationFailedPayload>,
        );
        return;
      case ROUTING_KEYS.PAYMENT_SUCCEEDED:
        await this.handlePaymentSucceeded(
          envelope as EventEnvelope<PaymentSucceededPayload>,
        );
        return;
      case ROUTING_KEYS.PAYMENT_FAILED:
        await this.handlePaymentFailed(
          envelope as EventEnvelope<PaymentFailedPayload>,
        );
        return;
      case ROUTING_KEYS.STOCK_RELEASED:
        await this.handleStockReleased(
          envelope as EventEnvelope<StockReleasedPayload>,
        );
        return;
      default:
        this.logger.warn(
          `Received unhandled event type "${envelope.eventType}" on queue "${QUEUES.ORDER_EVENTS}"`,
        );
    }
  }
}
