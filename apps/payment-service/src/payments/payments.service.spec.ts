import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  ROUTING_KEYS,
  USER_ROLES,
  type AuthenticatedUser,
} from '@ecommerce/contracts';
import type { PaymentConfig } from '../config/payment.config';
import type { OrderServicePort, OrderSummary } from '../ports/order-service.port';
import type {
  NormalizedWebhookEvent,
  PaymentGatewayPort,
} from '../ports/payment-gateway.port';
import type {
  PaymentRecord,
  PaymentRepositoryPort,
} from '../ports/payment-repository.port';
import { PaymentsService } from './payments.service';

const CUSTOMER_USER: AuthenticatedUser = {
  userId: 'user-1',
  email: 'jane.doe@example.com',
  role: USER_ROLES.CUSTOMER,
};

const OTHER_CUSTOMER: AuthenticatedUser = {
  userId: 'user-2',
  email: 'john.smith@example.com',
  role: USER_ROLES.CUSTOMER,
};

const ADMIN_USER: AuthenticatedUser = {
  userId: 'admin-1',
  email: 'admin@example.com',
  role: USER_ROLES.ADMIN,
};

const ORDER_ID = '550e8400-e29b-41d4-a716-446655440000';

function createConfig(overrides: Partial<PaymentConfig> = {}): PaymentConfig {
  return {
    port: 3005,
    nodeEnv: 'development',
    logLevel: 'debug',
    databaseUrl: 'postgresql://postgres:postgres@localhost:5433/payments_db',
    consulHost: 'localhost',
    consulPort: 8500,
    rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
    orderServiceFallbackUrl: 'http://localhost:3004',
    paymentProviderMode: 'mock',
    activeProvider: 'MOCK',
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    outboxPollIntervalMs: 2000,
    outboxMaxAttempts: 5,
    ...overrides,
  };
}

function createOrderSummary(
  overrides: Partial<OrderSummary> = {},
): OrderSummary {
  return {
    id: ORDER_ID,
    userId: CUSTOMER_USER.userId,
    status: 'STOCK_RESERVED',
    totalAmountCents: 6500,
    currency: 'USD',
    ...overrides,
  };
}

function createPaymentRecord(
  overrides: Partial<PaymentRecord> = {},
): PaymentRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'pay-1',
    orderId: ORDER_ID,
    userId: CUSTOMER_USER.userId,
    amountCents: 6500,
    currency: 'USD',
    status: 'PENDING',
    provider: 'MOCK',
    providerPaymentIntentId: 'pi_mock_123',
    clientSecret: 'pi_mock_123_secret_abc',
    idempotencyKey: `intent:${CUSTOMER_USER.userId}:${ORDER_ID}`,
    failureReason: null,
    createdAt: now,
    updatedAt: now,
    transactions: [],
    ...overrides,
  };
}

describe('PaymentsService', () => {
  let paymentRepo: jest.Mocked<PaymentRepositoryPort>;
  let paymentGateway: jest.Mocked<PaymentGatewayPort>;
  let orderClient: jest.Mocked<OrderServicePort>;
  let config: PaymentConfig;
  let service: PaymentsService;

  beforeEach(() => {
    paymentRepo = {
      findById: jest.fn(),
      findByOrderId: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      findByProviderIntentId: jest.fn(),
      hasProcessedProviderEvent: jest.fn(),
      createPayment: jest.fn(),
      recordOutcomeWithOutbox: jest.fn(),
    };

    paymentGateway = {
      provider: 'MOCK',
      createPaymentIntent: jest.fn(),
      refundPayment: jest.fn(),
      verifyWebhookSignature: jest.fn(),
    };

    orderClient = {
      getOrderById: jest.fn(),
    };

    config = createConfig();
    service = new PaymentsService(
      paymentRepo,
      paymentGateway,
      orderClient,
      config,
    );
  });

  describe('createPaymentIntent', () => {
    it('creates a payment intent for a STOCK_RESERVED order', async () => {
      const order = createOrderSummary();
      const persisted = createPaymentRecord();

      paymentRepo.findByIdempotencyKey.mockResolvedValue(null);
      orderClient.getOrderById.mockResolvedValue(order);
      paymentGateway.createPaymentIntent.mockResolvedValue({
        provider: 'MOCK',
        providerPaymentIntentId: 'pi_mock_123',
        clientSecret: 'pi_mock_123_secret_abc',
        status: 'PENDING',
      });
      paymentRepo.createPayment.mockResolvedValue(persisted);

      const result = await service.createPaymentIntent(
        CUSTOMER_USER,
        { orderId: ORDER_ID },
        undefined,
        'corr-123',
      );

      expect(result).toEqual(persisted);
      expect(orderClient.getOrderById).toHaveBeenCalledWith(
        ORDER_ID,
        CUSTOMER_USER,
        'corr-123',
      );
      expect(paymentGateway.createPaymentIntent).toHaveBeenCalledWith({
        orderId: ORDER_ID,
        userId: CUSTOMER_USER.userId,
        amountCents: 6500,
        currency: 'USD',
        idempotencyKey: `intent:${CUSTOMER_USER.userId}:${ORDER_ID}`,
      });
      expect(paymentRepo.createPayment).toHaveBeenCalledWith({
        orderId: ORDER_ID,
        userId: CUSTOMER_USER.userId,
        amountCents: 6500,
        currency: 'USD',
        status: 'PENDING',
        provider: 'MOCK',
        providerPaymentIntentId: 'pi_mock_123',
        clientSecret: 'pi_mock_123_secret_abc',
        idempotencyKey: `intent:${CUSTOMER_USER.userId}:${ORDER_ID}`,
      });
    });

    it('returns existing payment idempotently when same user reuses idempotency key', async () => {
      const existing = createPaymentRecord({ idempotencyKey: 'custom-key-1' });
      paymentRepo.findByIdempotencyKey.mockResolvedValue(existing);

      const result = await service.createPaymentIntent(
        CUSTOMER_USER,
        { orderId: ORDER_ID },
        'custom-key-1',
      );

      expect(result).toEqual(existing);
      expect(orderClient.getOrderById).not.toHaveBeenCalled();
      expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
      expect(paymentRepo.createPayment).not.toHaveBeenCalled();
    });

    it('throws ConflictException when idempotency key belongs to another user', async () => {
      const existing = createPaymentRecord({
        userId: OTHER_CUSTOMER.userId,
        idempotencyKey: 'shared-key',
      });
      paymentRepo.findByIdempotencyKey.mockResolvedValue(existing);

      await expect(
        service.createPaymentIntent(
          CUSTOMER_USER,
          { orderId: ORDER_ID },
          'shared-key',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('throws NotFoundException when order does not exist', async () => {
      paymentRepo.findByIdempotencyKey.mockResolvedValue(null);
      orderClient.getOrderById.mockResolvedValue(null);

      await expect(
        service.createPaymentIntent(CUSTOMER_USER, { orderId: ORDER_ID }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when order is not in STOCK_RESERVED status', async () => {
      paymentRepo.findByIdempotencyKey.mockResolvedValue(null);
      orderClient.getOrderById.mockResolvedValue(
        createOrderSummary({ status: 'PENDING' }),
      );

      await expect(
        service.createPaymentIntent(CUSTOMER_USER, { orderId: ORDER_ID }),
      ).rejects.toThrow(BadRequestException);
      expect(paymentGateway.createPaymentIntent).not.toHaveBeenCalled();
    });
  });

  describe('getPaymentById & getPaymentsByOrderId', () => {
    it('returns payment to its owner and to admins, but hides from other customers', async () => {
      const payment = createPaymentRecord();
      paymentRepo.findById.mockResolvedValue(payment);

      await expect(
        service.getPaymentById(CUSTOMER_USER, payment.id),
      ).resolves.toEqual(payment);
      await expect(
        service.getPaymentById(ADMIN_USER, payment.id),
      ).resolves.toEqual(payment);
      await expect(
        service.getPaymentById(OTHER_CUSTOMER, payment.id),
      ).rejects.toThrow(NotFoundException);
    });

    it('filters order payments by ownership for customers and returns all for admins', async () => {
      const payment = createPaymentRecord();
      paymentRepo.findByOrderId.mockResolvedValue([payment]);

      await expect(
        service.getPaymentsByOrderId(CUSTOMER_USER, ORDER_ID),
      ).resolves.toEqual([payment]);
      await expect(
        service.getPaymentsByOrderId(OTHER_CUSTOMER, ORDER_ID),
      ).resolves.toEqual([]);
      await expect(
        service.getPaymentsByOrderId(ADMIN_USER, ORDER_ID),
      ).resolves.toEqual([payment]);
    });
  });

  describe('handleWebhook', () => {
    it('records payment_intent.succeeded with atomic PAYMENT_SUCCEEDED outbox event', async () => {
      const payment = createPaymentRecord({ status: 'PENDING' });
      const webhookEvent: NormalizedWebhookEvent = {
        providerEventId: 'evt_1',
        type: 'payment_intent.succeeded',
        providerPaymentIntentId: payment.providerPaymentIntentId,
        rawMetadata: { id: 'evt_1' },
      };

      paymentGateway.verifyWebhookSignature.mockReturnValue(webhookEvent);
      paymentRepo.hasProcessedProviderEvent.mockResolvedValue(false);
      paymentRepo.findByProviderIntentId.mockResolvedValue(payment);
      paymentRepo.recordOutcomeWithOutbox.mockResolvedValue(
        createPaymentRecord({ status: 'SUCCEEDED' }),
      );

      const result = await service.handleWebhook(
        Buffer.from('{}', 'utf8'),
        'sig_test',
        'corr-webhook-1',
      );

      expect(result).toEqual({ received: true });
      expect(paymentRepo.recordOutcomeWithOutbox).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: payment.id,
          nextStatus: 'SUCCEEDED',
          transactionType: 'CHARGE_SUCCEEDED',
          providerEventId: 'evt_1',
          amountCents: payment.amountCents,
          outboxEvent: expect.objectContaining({
            aggregateType: 'Payment',
            aggregateId: payment.id,
            eventType: ROUTING_KEYS.PAYMENT_SUCCEEDED,
            correlationId: 'corr-webhook-1',
            payload: expect.objectContaining({
              paymentId: payment.id,
              orderId: payment.orderId,
              userId: payment.userId,
              amountCents: payment.amountCents,
              currency: payment.currency,
              providerReference: payment.providerPaymentIntentId,
            }),
          }),
        }),
      );
    });

    it('records payment_intent.payment_failed with atomic PAYMENT_FAILED outbox event', async () => {
      const payment = createPaymentRecord({ status: 'PENDING' });
      const webhookEvent: NormalizedWebhookEvent = {
        providerEventId: 'evt_2',
        type: 'payment_intent.payment_failed',
        providerPaymentIntentId: payment.providerPaymentIntentId,
        failureReason: 'Insufficient funds',
        rawMetadata: { id: 'evt_2' },
      };

      paymentGateway.verifyWebhookSignature.mockReturnValue(webhookEvent);
      paymentRepo.hasProcessedProviderEvent.mockResolvedValue(false);
      paymentRepo.findByProviderIntentId.mockResolvedValue(payment);
      paymentRepo.recordOutcomeWithOutbox.mockResolvedValue(
        createPaymentRecord({
          status: 'FAILED',
          failureReason: 'Insufficient funds',
        }),
      );

      const result = await service.handleWebhook(
        Buffer.from('{}', 'utf8'),
        'sig_test',
        'corr-webhook-2',
      );

      expect(result).toEqual({ received: true });
      expect(paymentRepo.recordOutcomeWithOutbox).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: payment.id,
          nextStatus: 'FAILED',
          transactionType: 'CHARGE_FAILED',
          providerEventId: 'evt_2',
          amountCents: payment.amountCents,
          failureReason: 'Insufficient funds',
          outboxEvent: expect.objectContaining({
            aggregateType: 'Payment',
            aggregateId: payment.id,
            eventType: ROUTING_KEYS.PAYMENT_FAILED,
            correlationId: 'corr-webhook-2',
            payload: expect.objectContaining({
              paymentId: payment.id,
              orderId: payment.orderId,
              userId: payment.userId,
              amountCents: payment.amountCents,
              currency: payment.currency,
              reason: 'Insufficient funds',
            }),
          }),
        }),
      );
    });

    it('deduplicates already processed webhook provider events', async () => {
      paymentGateway.verifyWebhookSignature.mockReturnValue({
        providerEventId: 'evt_dup',
        type: 'payment_intent.succeeded',
        providerPaymentIntentId: 'pi_mock_123',
        rawMetadata: {},
      });
      paymentRepo.hasProcessedProviderEvent.mockResolvedValue(true);

      const result = await service.handleWebhook(
        Buffer.from('{}', 'utf8'),
        'sig_test',
      );

      expect(result).toEqual({ received: true, duplicate: true });
      expect(paymentRepo.findByProviderIntentId).not.toHaveBeenCalled();
      expect(paymentRepo.recordOutcomeWithOutbox).not.toHaveBeenCalled();
    });

    it('returns duplicate when payment is already SUCCEEDED', async () => {
      paymentGateway.verifyWebhookSignature.mockReturnValue({
        providerEventId: 'evt_new',
        type: 'payment_intent.succeeded',
        providerPaymentIntentId: 'pi_mock_123',
        rawMetadata: {},
      });
      paymentRepo.hasProcessedProviderEvent.mockResolvedValue(false);
      paymentRepo.findByProviderIntentId.mockResolvedValue(
        createPaymentRecord({ status: 'SUCCEEDED' }),
      );

      const result = await service.handleWebhook(
        Buffer.from('{}', 'utf8'),
        'sig_test',
      );

      expect(result).toEqual({ received: true, duplicate: true });
      expect(paymentRepo.recordOutcomeWithOutbox).not.toHaveBeenCalled();
    });

    it('returns received: true without recording for ignored event types', async () => {
      paymentGateway.verifyWebhookSignature.mockReturnValue({
        providerEventId: 'evt_ignored',
        type: 'ignored',
        providerPaymentIntentId: '',
        rawMetadata: {},
      });

      const result = await service.handleWebhook(
        Buffer.from('{}', 'utf8'),
        'sig_test',
      );

      expect(result).toEqual({ received: true });
      expect(paymentRepo.hasProcessedProviderEvent).not.toHaveBeenCalled();
    });
  });

  describe('simulateOutcome', () => {
    it('blocks simulation in production mode', async () => {
      const prodService = new PaymentsService(
        paymentRepo,
        paymentGateway,
        orderClient,
        createConfig({ nodeEnv: 'production', activeProvider: 'MOCK' }),
      );

      await expect(
        prodService.simulateOutcome(CUSTOMER_USER, 'pay-1', {
          outcome: 'succeeded',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('blocks simulation when activeProvider is STRIPE', async () => {
      const stripeService = new PaymentsService(
        paymentRepo,
        paymentGateway,
        orderClient,
        createConfig({ nodeEnv: 'development', activeProvider: 'STRIPE' }),
      );

      await expect(
        stripeService.simulateOutcome(CUSTOMER_USER, 'pay-1', {
          outcome: 'succeeded',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('simulates succeeded payment and emits PAYMENT_SUCCEEDED outbox event in MOCK mode', async () => {
      const payment = createPaymentRecord({ status: 'PENDING' });
      const updated = createPaymentRecord({ status: 'SUCCEEDED' });
      paymentRepo.findById.mockResolvedValue(payment);
      paymentRepo.recordOutcomeWithOutbox.mockResolvedValue(updated);

      const result = await service.simulateOutcome(
        CUSTOMER_USER,
        payment.id,
        { outcome: 'succeeded' },
        'corr-sim-1',
      );

      expect(result).toEqual(updated);
      expect(paymentRepo.recordOutcomeWithOutbox).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: payment.id,
          nextStatus: 'SUCCEEDED',
          transactionType: 'CHARGE_SUCCEEDED',
          providerEventId: expect.stringMatching(/^evt_mock_/),
          outboxEvent: expect.objectContaining({
            eventType: ROUTING_KEYS.PAYMENT_SUCCEEDED,
            correlationId: 'corr-sim-1',
          }),
        }),
      );
    });

    it('simulates failed payment and emits PAYMENT_FAILED outbox event in MOCK mode', async () => {
      const payment = createPaymentRecord({ status: 'PENDING' });
      const updated = createPaymentRecord({
        status: 'FAILED',
        failureReason: 'Card declined',
      });
      paymentRepo.findById.mockResolvedValue(payment);
      paymentRepo.recordOutcomeWithOutbox.mockResolvedValue(updated);

      const result = await service.simulateOutcome(
        CUSTOMER_USER,
        payment.id,
        { outcome: 'failed', failureReason: 'Card declined' },
        'corr-sim-2',
      );

      expect(result).toEqual(updated);
      expect(paymentRepo.recordOutcomeWithOutbox).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: payment.id,
          nextStatus: 'FAILED',
          transactionType: 'CHARGE_FAILED',
          failureReason: 'Card declined',
          outboxEvent: expect.objectContaining({
            eventType: ROUTING_KEYS.PAYMENT_FAILED,
            correlationId: 'corr-sim-2',
            payload: expect.objectContaining({
              reason: 'Card declined',
            }),
          }),
        }),
      );
    });

    it('rejects simulation if payment is already in a terminal status', async () => {
      paymentRepo.findById.mockResolvedValue(
        createPaymentRecord({ status: 'SUCCEEDED' }),
      );

      await expect(
        service.simulateOutcome(CUSTOMER_USER, 'pay-1', { outcome: 'failed' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('refundPayment', () => {
    it('refunds a SUCCEEDED payment via gateway and records REFUNDED outcome', async () => {
      const payment = createPaymentRecord({
        status: 'SUCCEEDED',
        amountCents: 6500,
      });
      const refunded = createPaymentRecord({ status: 'REFUNDED' });

      paymentRepo.findById.mockResolvedValue(payment);
      paymentGateway.refundPayment.mockResolvedValue({
        refundId: 're_mock_123',
        status: 'succeeded',
        amountCents: 2500,
      });
      paymentRepo.recordOutcomeWithOutbox.mockResolvedValue(refunded);

      const result = await service.refundPayment(ADMIN_USER, payment.id, {
        amountCents: 2500,
        reason: 'Partial return',
      });

      expect(result).toEqual(refunded);
      expect(paymentGateway.refundPayment).toHaveBeenCalledWith(
        payment.providerPaymentIntentId,
        2500,
      );
      expect(paymentRepo.recordOutcomeWithOutbox).toHaveBeenCalledWith({
        paymentId: payment.id,
        nextStatus: 'REFUNDED',
        transactionType: 'REFUND',
        providerEventId: 're_mock_123',
        amountCents: 2500,
        rawMetadata: {
          refundedBy: ADMIN_USER.userId,
          reason: 'Partial return',
        },
      });
    });

    it('rejects refunding a payment that is not SUCCEEDED', async () => {
      paymentRepo.findById.mockResolvedValue(
        createPaymentRecord({ status: 'PENDING' }),
      );

      await expect(
        service.refundPayment(ADMIN_USER, 'pay-1', {}),
      ).rejects.toThrow(BadRequestException);
      expect(paymentGateway.refundPayment).not.toHaveBeenCalled();
    });

    it('rejects refund amount exceeding original payment amount', async () => {
      paymentRepo.findById.mockResolvedValue(
        createPaymentRecord({ status: 'SUCCEEDED', amountCents: 5000 }),
      );

      await expect(
        service.refundPayment(ADMIN_USER, 'pay-1', { amountCents: 6000 }),
      ).rejects.toThrow(BadRequestException);
      expect(paymentGateway.refundPayment).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when payment does not exist', async () => {
      paymentRepo.findById.mockResolvedValue(null);

      await expect(
        service.refundPayment(ADMIN_USER, 'missing-id', {}),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
