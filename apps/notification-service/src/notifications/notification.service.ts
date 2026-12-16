import { Inject, Injectable, Logger } from '@nestjs/common';
import { withExponentialBackoff } from '@ecommerce/common';
import {
  ROUTING_KEYS,
  type EventEnvelope,
  type OrderCreatedPayload,
  type OrderShippedPayload,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type UserEmailVerificationRequestedPayload,
  type UserRegisteredPayload,
} from '@ecommerce/contracts';
import {
  DEDUP_STORE_PORT,
  type DedupStorePort,
} from '../ports/dedup-store.port';
import {
  EMAIL_PORT,
  type EmailPort,
  type SendEmailInput,
} from '../ports/email.port';
import { SMS_PORT, type SendSmsInput, type SmsPort } from '../ports/sms.port';
import {
  USER_CONTACT_PORT,
  type UserContactPort,
} from '../ports/user-contact.port';
import {
  buildEmailVerificationEmail,
  buildOrderCancelledEmail,
  buildOrderCreatedEmail,
  buildOrderShippedEmail,
  buildPaymentFailedEmail,
  buildPaymentSucceededEmail,
  buildWelcomeEmail,
  formatCurrency,
} from '../templates/email-templates';

export interface OrderCancelledPayload {
  orderId: string;
  userId: string;
  reason: string;
}

const DELIVERY_RETRY_OPTIONS = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  jitter: true,
} as const;

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @Inject(EMAIL_PORT)
    private readonly emailPort: EmailPort,
    @Inject(SMS_PORT)
    private readonly smsPort: SmsPort,
    @Inject(USER_CONTACT_PORT)
    private readonly userContactPort: UserContactPort,
    @Inject(DEDUP_STORE_PORT)
    private readonly dedupStore: DedupStorePort,
  ) {}

  async handleEvent(envelope: EventEnvelope<unknown>): Promise<void> {
    const alreadyProcessed = await this.dedupStore.hasProcessed(
      envelope.eventId,
    );
    if (alreadyProcessed) {
      this.logger.debug(
        `Skipping already-processed event "${envelope.eventId}" (${envelope.eventType})`,
      );
      return;
    }

    switch (envelope.eventType) {
      case ROUTING_KEYS.USER_REGISTERED: {
        const payload = envelope.payload as UserRegisteredPayload;
        await this.userContactPort.cacheContact({
          userId: payload.userId,
          email: payload.email,
          firstName: payload.firstName,
          lastName: payload.lastName,
        });
        const email = buildWelcomeEmail(payload);
        await this.deliverEmail({
          to: payload.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        break;
      }

      case ROUTING_KEYS.USER_EMAIL_VERIFICATION_REQUESTED: {
        const payload =
          envelope.payload as UserEmailVerificationRequestedPayload;
        const email = buildEmailVerificationEmail(payload);
        await this.deliverEmail({
          to: payload.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        break;
      }

      case ROUTING_KEYS.ORDER_CREATED: {
        const payload = envelope.payload as OrderCreatedPayload;
        const contact = await this.userContactPort.resolveContact(
          payload.userId,
          envelope.correlationId,
        );
        if (!contact) {
          this.logger.warn(
            `Cannot deliver ${ROUTING_KEYS.ORDER_CREATED} notification for order "${payload.orderId}": contact not found for user "${payload.userId}"`,
          );
          return;
        }
        const email = buildOrderCreatedEmail(contact.firstName, payload);
        await this.deliverEmail({
          to: contact.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        break;
      }

      case ROUTING_KEYS.PAYMENT_SUCCEEDED: {
        const payload = envelope.payload as PaymentSucceededPayload;
        const contact = await this.userContactPort.resolveContact(
          payload.userId,
          envelope.correlationId,
        );
        if (!contact) {
          this.logger.warn(
            `Cannot deliver ${ROUTING_KEYS.PAYMENT_SUCCEEDED} notification for order "${payload.orderId}": contact not found for user "${payload.userId}"`,
          );
          return;
        }
        const email = buildPaymentSucceededEmail(contact.firstName, payload);
        await this.deliverEmail({
          to: contact.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        if (contact.phone) {
          await this.deliverSms({
            to: contact.phone,
            message: `Payment of ${formatCurrency(payload.amountCents, payload.currency)} confirmed for order ${payload.orderId}.`,
            correlationId: envelope.correlationId,
          });
        }
        break;
      }

      case ROUTING_KEYS.PAYMENT_FAILED: {
        const payload = envelope.payload as PaymentFailedPayload;
        const contact = await this.userContactPort.resolveContact(
          payload.userId,
          envelope.correlationId,
        );
        if (!contact) {
          this.logger.warn(
            `Cannot deliver ${ROUTING_KEYS.PAYMENT_FAILED} notification for order "${payload.orderId}": contact not found for user "${payload.userId}"`,
          );
          return;
        }
        const email = buildPaymentFailedEmail(contact.firstName, payload);
        await this.deliverEmail({
          to: contact.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        break;
      }

      case ROUTING_KEYS.ORDER_SHIPPED: {
        const payload = envelope.payload as OrderShippedPayload;
        const contact = await this.userContactPort.resolveContact(
          payload.userId,
          envelope.correlationId,
        );
        if (!contact) {
          this.logger.warn(
            `Cannot deliver ${ROUTING_KEYS.ORDER_SHIPPED} notification for order "${payload.orderId}": contact not found for user "${payload.userId}"`,
          );
          return;
        }
        const email = buildOrderShippedEmail(contact.firstName, payload);
        await this.deliverEmail({
          to: contact.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        if (contact.phone) {
          await this.deliverSms({
            to: contact.phone,
            message: `Your order ${payload.orderId} shipped via ${payload.carrier}. Tracking: ${payload.trackingNumber}`,
            correlationId: envelope.correlationId,
          });
        }
        break;
      }

      case ROUTING_KEYS.ORDER_CANCELLED: {
        const payload = envelope.payload as OrderCancelledPayload;
        const contact = await this.userContactPort.resolveContact(
          payload.userId,
          envelope.correlationId,
        );
        if (!contact) {
          this.logger.warn(
            `Cannot deliver ${ROUTING_KEYS.ORDER_CANCELLED} notification for order "${payload.orderId}": contact not found for user "${payload.userId}"`,
          );
          return;
        }
        const email = buildOrderCancelledEmail(contact.firstName, payload);
        await this.deliverEmail({
          to: contact.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          correlationId: envelope.correlationId,
        });
        break;
      }

      default:
        this.logger.warn(
          `Received unsupported event type "${envelope.eventType}" (eventId="${envelope.eventId}")`,
        );
        return;
    }

    await this.dedupStore.markProcessed(envelope.eventId);
  }

  private async deliverEmail(input: SendEmailInput): Promise<void> {
    await withExponentialBackoff(
      () => this.emailPort.sendEmail(input),
      DELIVERY_RETRY_OPTIONS,
    );
  }

  private async deliverSms(input: SendSmsInput): Promise<void> {
    await withExponentialBackoff(
      () => this.smsPort.sendSms(input),
      DELIVERY_RETRY_OPTIONS,
    );
  }
}
