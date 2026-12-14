import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RabbitMqService } from '@ecommerce/common';
import {
  DLQ_QUEUES,
  QUEUES,
  ROUTING_KEYS,
  type EventEnvelope,
  type OrderCreatedPayload,
} from '@ecommerce/contracts';
import { CART_CONFIG, type CartConfig } from '../config/cart.config';
import { CartRedisService } from '../redis/cart-redis.service';

@Injectable()
export class CartEventsConsumer implements OnModuleInit {
  private readonly logger = new Logger(CartEventsConsumer.name);

  constructor(
    private readonly rabbitMqService: RabbitMqService,
    private readonly cartRedisService: CartRedisService,
    @Inject(CART_CONFIG)
    private readonly config: CartConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.nodeEnv === 'test') {
      return;
    }

    try {
      await this.rabbitMqService.assertQueueWithDlq(
        QUEUES.CART_EVENTS,
        DLQ_QUEUES.CART_EVENTS_DLQ,
        [ROUTING_KEYS.ORDER_CREATED],
      );

      await this.rabbitMqService.consume<OrderCreatedPayload>(
        QUEUES.CART_EVENTS,
        (envelope: EventEnvelope<OrderCreatedPayload>) =>
          this.handleOrderCreated(envelope),
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to initialize RabbitMQ consumer on "${QUEUES.CART_EVENTS}"; continuing without event consumption: ${message}`,
      );
    }
  }

  async handleOrderCreated(
    envelope: EventEnvelope<OrderCreatedPayload>,
  ): Promise<void> {
    const { userId, orderId } = envelope.payload;

    await this.cartRedisService.clearCart(userId);

    this.logger.log(
      `Cleared cart for user "${userId}" after order "${orderId}" was created (correlationId=${envelope.correlationId})`,
    );
  }
}
