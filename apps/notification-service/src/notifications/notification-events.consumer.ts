import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RabbitMqService } from '@ecommerce/common';
import { DLQ_QUEUES, QUEUES, ROUTING_KEYS } from '@ecommerce/contracts';
import {
  NOTIFICATION_CONFIG,
  type NotificationConfig,
} from '../config/notification.config';
import { NotificationService } from './notification.service';

@Injectable()
export class NotificationEventsConsumer implements OnModuleInit {
  private readonly logger = new Logger(NotificationEventsConsumer.name);

  constructor(
    private readonly rabbitMqService: RabbitMqService,
    private readonly notificationService: NotificationService,
    @Inject(NOTIFICATION_CONFIG)
    private readonly config: NotificationConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.nodeEnv === 'test') {
      return;
    }

    try {
      await this.rabbitMqService.assertQueueWithDlq(
        QUEUES.NOTIFICATION_EVENTS,
        DLQ_QUEUES.NOTIFICATION_EVENTS_DLQ,
        [
          ROUTING_KEYS.USER_REGISTERED,
          ROUTING_KEYS.USER_EMAIL_VERIFICATION_REQUESTED,
          ROUTING_KEYS.ORDER_CREATED,
          ROUTING_KEYS.PAYMENT_SUCCEEDED,
          ROUTING_KEYS.PAYMENT_FAILED,
          ROUTING_KEYS.ORDER_SHIPPED,
          ROUTING_KEYS.ORDER_CANCELLED,
        ],
      );

      await this.rabbitMqService.consume<unknown>(
        QUEUES.NOTIFICATION_EVENTS,
        async (envelope) => {
          await this.notificationService.handleEvent(envelope);
        },
      );

      this.logger.log(
        `Subscribed to RabbitMQ queue "${QUEUES.NOTIFICATION_EVENTS}" for domain notification events`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to initialize notification events consumer on queue "${QUEUES.NOTIFICATION_EVENTS}": ${message}`,
      );
    }
  }
}
