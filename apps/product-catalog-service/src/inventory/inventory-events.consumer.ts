import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RabbitMqService } from '@ecommerce/common';
import {
  DLQ_QUEUES,
  QUEUES,
  ROUTING_KEYS,
  type EventEnvelope,
  type OrderCreatedPayload,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
} from '@ecommerce/contracts';
import { CATALOG_CONFIG, type CatalogConfig } from '../config/catalog.config';
import { InventoryExpiryQueue } from './inventory-expiry.queue';
import { InventoryService } from './inventory.service';

interface OrderReleaseEventPayload {
  orderId: string;
  reason?: string;
}

type InventoryEventPayload =
  | OrderCreatedPayload
  | PaymentSucceededPayload
  | PaymentFailedPayload
  | OrderReleaseEventPayload;

@Injectable()
export class InventoryEventsConsumer implements OnModuleInit {
  private readonly logger = new Logger(InventoryEventsConsumer.name);

  constructor(
    private readonly rabbitMqService: RabbitMqService,
    private readonly inventoryService: InventoryService,
    private readonly expiryQueue: InventoryExpiryQueue,
    @Inject(CATALOG_CONFIG)
    private readonly config: CatalogConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    this.expiryQueue.registerExpiryHandler(async (orderId: string) => {
      await this.inventoryService.releaseReservation(
        orderId,
        'Reservation expired',
        'EXPIRED',
      );
    });

    if (this.config.nodeEnv === 'test') {
      return;
    }

    try {
      await this.rabbitMqService.assertQueueWithDlq(
        QUEUES.CATALOG_INVENTORY_EVENTS,
        DLQ_QUEUES.CATALOG_INVENTORY_EVENTS_DLQ,
        [
          ROUTING_KEYS.ORDER_CREATED,
          ROUTING_KEYS.STOCK_RESERVE_REQUESTED,
          ROUTING_KEYS.PAYMENT_SUCCEEDED,
          ROUTING_KEYS.PAYMENT_FAILED,
          ROUTING_KEYS.ORDER_CANCELLED,
          ROUTING_KEYS.STOCK_RELEASE_REQUESTED,
        ],
      );

      await this.rabbitMqService.consume<InventoryEventPayload>(
        QUEUES.CATALOG_INVENTORY_EVENTS,
        async (envelope: EventEnvelope<InventoryEventPayload>) => {
          await this.handleEvent(envelope);
        },
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to initialize inventory RabbitMQ consumer; skipping subscription: ${message}`,
      );
    }
  }

  private async handleEvent(
    envelope: EventEnvelope<InventoryEventPayload>,
  ): Promise<void> {
    switch (envelope.eventType) {
      case ROUTING_KEYS.ORDER_CREATED:
      case ROUTING_KEYS.STOCK_RESERVE_REQUESTED: {
        const payload = envelope.payload as OrderCreatedPayload;
        await this.inventoryService.reserveStockForOrder(payload, envelope.correlationId);
        return;
      }

      case ROUTING_KEYS.PAYMENT_SUCCEEDED: {
        const payload = envelope.payload as PaymentSucceededPayload;
        await this.inventoryService.commitReservation(payload.orderId);
        return;
      }

      case ROUTING_KEYS.PAYMENT_FAILED: {
        const payload = envelope.payload as PaymentFailedPayload;
        await this.inventoryService.releaseReservation(
          payload.orderId,
          payload.reason || 'Payment failed',
          'RELEASED',
          envelope.correlationId,
        );
        return;
      }

      case ROUTING_KEYS.ORDER_CANCELLED: {
        const payload = envelope.payload as OrderReleaseEventPayload;
        await this.inventoryService.releaseReservation(
          payload.orderId,
          payload.reason ?? 'Order cancelled',
          'RELEASED',
          envelope.correlationId,
        );
        return;
      }

      case ROUTING_KEYS.STOCK_RELEASE_REQUESTED: {
        const payload = envelope.payload as OrderReleaseEventPayload;
        await this.inventoryService.releaseReservation(
          payload.orderId,
          payload.reason ?? 'Stock release requested',
          'RELEASED',
          envelope.correlationId,
        );
        return;
      }

      default:
        this.logger.debug(
          `Ignoring unhandled inventory event type "${envelope.eventType}"`,
        );
    }
  }
}
