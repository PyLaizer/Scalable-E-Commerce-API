import { Logger } from '@nestjs/common';
import {
  ROUTING_KEYS,
  type EventEnvelope,
  type OrderCreatedPayload,
  type OrderShippedPayload,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
  type RoutingKey,
  type UserEmailVerificationRequestedPayload,
  type UserRegisteredPayload,
} from '@ecommerce/contracts';
import type { DedupStorePort } from '../ports/dedup-store.port';
import type { EmailPort } from '../ports/email.port';
import type { SmsPort } from '../ports/sms.port';
import type { UserContact, UserContactPort } from '../ports/user-contact.port';
import {
  NotificationService,
  type OrderCancelledPayload,
} from './notification.service';

function makeEnvelope<T>(
  eventType: RoutingKey,
  payload: T,
  overrides?: Partial<Pick<EventEnvelope<T>, 'eventId' | 'correlationId'>>,
): EventEnvelope<T> {
  return {
    eventId: overrides?.eventId ?? 'evt-123',
    eventType,
    occurredAt: '2026-01-15T10:00:00.000Z',
    correlationId: overrides?.correlationId ?? 'corr-456',
    version: 1,
    payload,
  };
}

describe('NotificationService', () => {
  let service: NotificationService;
  let emailPort: jest.Mocked<EmailPort>;
  let smsPort: jest.Mocked<SmsPort>;
  let userContactPort: jest.Mocked<UserContactPort>;
  let dedupStore: jest.Mocked<DedupStorePort>;

  const sampleContact: UserContact = {
    userId: 'user-1',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    phone: '+15551234567',
  };

  beforeEach(() => {
    emailPort = {
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    smsPort = {
      sendSms: jest.fn().mockResolvedValue(undefined),
    };
    userContactPort = {
      cacheContact: jest.fn().mockResolvedValue(undefined),
      resolveContact: jest.fn().mockResolvedValue(sampleContact),
    };
    dedupStore = {
      hasProcessed: jest.fn().mockResolvedValue(false),
      markProcessed: jest.fn().mockResolvedValue(undefined),
    };

    service = new NotificationService(
      emailPort,
      smsPort,
      userContactPort,
      dedupStore,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('caches contact, sends welcome email, and marks processed on user.registered', async () => {
    const payload: UserRegisteredPayload = {
      userId: 'user-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      registeredAt: '2026-01-15T10:00:00.000Z',
    };
    const envelope = makeEnvelope(ROUTING_KEYS.USER_REGISTERED, payload);

    await service.handleEvent(envelope);

    expect(userContactPort.cacheContact).toHaveBeenCalledWith({
      userId: 'user-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailPort.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        correlationId: 'corr-456',
      }),
    );
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends verification email and marks processed on user.email_verification_requested', async () => {
    const payload: UserEmailVerificationRequestedPayload = {
      userId: 'user-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      verificationUrl: 'http://localhost:4000/verify-email?token=abc123',
      expiresAt: '2026-01-16T10:00:00.000Z',
    };
    const envelope = makeEnvelope(
      ROUTING_KEYS.USER_EMAIL_VERIFICATION_REQUESTED,
      payload,
      { eventId: 'evt-verify-1' },
    );

    await service.handleEvent(envelope);

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailPort.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: expect.stringContaining('Verify your email'),
        html: expect.stringContaining('http://localhost:4000/verify-email?token=abc123'),
        text: expect.stringContaining('http://localhost:4000/verify-email?token=abc123'),
        correlationId: 'corr-456',
      }),
    );
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-verify-1');
  });

  it('resolves contact, sends order created email, and marks processed on order.created', async () => {
    const payload: OrderCreatedPayload = {
      orderId: 'order-1',
      userId: 'user-1',
      items: [
        {
          productId: 'prod-1',
          sku: 'SKU-1',
          name: 'Mechanical Keyboard',
          unitPriceCents: 12999,
          quantity: 1,
        },
      ],
      totalAmountCents: 12999,
      currency: 'USD',
      shippingAddress: '123 Analytical Engine Way',
    };
    const envelope = makeEnvelope(ROUTING_KEYS.ORDER_CREATED, payload);

    await service.handleEvent(envelope);

    expect(userContactPort.resolveContact).toHaveBeenCalledWith(
      'user-1',
      'corr-456',
    );
    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailPort.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        correlationId: 'corr-456',
      }),
    );
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends email and SMS confirmation on payment.succeeded when phone exists', async () => {
    const payload: PaymentSucceededPayload = {
      paymentId: 'pay-1',
      orderId: 'order-1',
      userId: 'user-1',
      amountCents: 12999,
      currency: 'USD',
      providerReference: 'pi_123',
      paidAt: '2026-01-15T10:05:00.000Z',
    };
    const envelope = makeEnvelope(ROUTING_KEYS.PAYMENT_SUCCEEDED, payload);

    await service.handleEvent(envelope);

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(smsPort.sendSms).toHaveBeenCalledTimes(1);
    expect(smsPort.sendSms).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '+15551234567',
        correlationId: 'corr-456',
        message: expect.stringContaining('order-1'),
      }),
    );
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends email only on payment.succeeded when contact has no phone', async () => {
    userContactPort.resolveContact.mockResolvedValue({
      ...sampleContact,
      phone: null,
    });
    const payload: PaymentSucceededPayload = {
      paymentId: 'pay-2',
      orderId: 'order-2',
      userId: 'user-1',
      amountCents: 5000,
      currency: 'USD',
      providerReference: 'pi_456',
      paidAt: '2026-01-15T10:05:00.000Z',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.PAYMENT_SUCCEEDED, payload),
    );

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends payment failed email and marks processed on payment.failed', async () => {
    const payload: PaymentFailedPayload = {
      paymentId: 'pay-3',
      orderId: 'order-3',
      userId: 'user-1',
      amountCents: 5000,
      currency: 'USD',
      reason: 'Insufficient funds',
      failedAt: '2026-01-15T10:06:00.000Z',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.PAYMENT_FAILED, payload),
    );

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailPort.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        correlationId: 'corr-456',
      }),
    );
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends email and tracking SMS on order.shipped when phone exists', async () => {
    const payload: OrderShippedPayload = {
      orderId: 'order-4',
      userId: 'user-1',
      carrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      shippedAt: '2026-01-16T08:00:00.000Z',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.ORDER_SHIPPED, payload),
    );

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(smsPort.sendSms).toHaveBeenCalledTimes(1);
    expect(smsPort.sendSms).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '+15551234567',
        correlationId: 'corr-456',
        message: expect.stringContaining('1Z999AA10123456784'),
      }),
    );
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('sends order cancelled email and marks processed on order.cancelled', async () => {
    const payload: OrderCancelledPayload = {
      orderId: 'order-5',
      userId: 'user-1',
      reason: 'Customer requested cancellation',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.ORDER_CANCELLED, payload),
    );

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailPort.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        correlationId: 'corr-456',
      }),
    );
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-123');
  });

  it('skips delivery completely for duplicate eventId', async () => {
    dedupStore.hasProcessed.mockResolvedValue(true);
    const payload: OrderCancelledPayload = {
      orderId: 'order-dup',
      userId: 'user-1',
      reason: 'Duplicate event',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.ORDER_CANCELLED, payload, {
        eventId: 'evt-dup',
      }),
    );

    expect(dedupStore.hasProcessed).toHaveBeenCalledWith('evt-dup');
    expect(userContactPort.resolveContact).not.toHaveBeenCalled();
    expect(emailPort.sendEmail).not.toHaveBeenCalled();
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).not.toHaveBeenCalled();
  });

  it('logs warning without throwing when user contact cannot be resolved', async () => {
    userContactPort.resolveContact.mockResolvedValue(null);
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const payload: OrderCancelledPayload = {
      orderId: 'order-missing-user',
      userId: 'user-missing',
      reason: 'Out of stock',
    };

    await expect(
      service.handleEvent(makeEnvelope(ROUTING_KEYS.ORDER_CANCELLED, payload)),
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalled();
    expect(emailPort.sendEmail).not.toHaveBeenCalled();
    expect(smsPort.sendSms).not.toHaveBeenCalled();
    expect(dedupStore.markProcessed).not.toHaveBeenCalled();
  });

  it('retries transient email errors with exponential backoff and marks processed on success', async () => {
    emailPort.sendEmail
      .mockRejectedValueOnce(new Error('SMTP timeout 1'))
      .mockRejectedValueOnce(new Error('SMTP timeout 2'))
      .mockResolvedValueOnce(undefined);

    const payload: OrderCancelledPayload = {
      orderId: 'order-retry',
      userId: 'user-1',
      reason: 'Transient failure test',
    };

    await service.handleEvent(
      makeEnvelope(ROUTING_KEYS.ORDER_CANCELLED, payload, {
        eventId: 'evt-retry',
      }),
    );

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(3);
    expect(dedupStore.markProcessed).toHaveBeenCalledWith('evt-retry');
  });

  it('rethrows permanent email failure after 3 retries and does NOT mark eventId processed', async () => {
    emailPort.sendEmail.mockRejectedValue(new Error('SMTP permanently down'));

    const payload: OrderCancelledPayload = {
      orderId: 'order-dlq',
      userId: 'user-1',
      reason: 'Permanent failure test',
    };

    await expect(
      service.handleEvent(
        makeEnvelope(ROUTING_KEYS.ORDER_CANCELLED, payload, {
          eventId: 'evt-dlq',
        }),
      ),
    ).rejects.toThrow('SMTP permanently down');

    expect(emailPort.sendEmail).toHaveBeenCalledTimes(3);
    expect(dedupStore.markProcessed).not.toHaveBeenCalled();
  });
});
