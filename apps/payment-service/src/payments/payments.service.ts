import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ROUTING_KEYS,
  USER_ROLES,
  type AuthenticatedUser,
  type PaymentFailedPayload,
  type PaymentSucceededPayload,
} from '@ecommerce/contracts';
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import {
  ORDER_SERVICE_PORT,
  type OrderServicePort,
} from '../ports/order-service.port';
import {
  PAYMENT_GATEWAY_PORT,
  type PaymentGatewayPort,
} from '../ports/payment-gateway.port';
import {
  PAYMENT_REPOSITORY_PORT,
  type PaymentRecord,
  type PaymentRepositoryPort,
} from '../ports/payment-repository.port';
import type { CreatePaymentIntentDto } from './dto/create-payment-intent.dto';
import type { RefundPaymentDto } from './dto/refund-payment.dto';
import type { SimulatePaymentDto } from './dto/simulate-payment.dto';

export interface WebhookResult {
  received: boolean;
  duplicate?: boolean;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepo: PaymentRepositoryPort,
    @Inject(PAYMENT_GATEWAY_PORT)
    private readonly paymentGateway: PaymentGatewayPort,
    @Inject(ORDER_SERVICE_PORT)
    private readonly orderClient: OrderServicePort,
    @Inject(PAYMENT_CONFIG)
    private readonly config: PaymentConfig,
  ) {}

  async createPaymentIntent(
    user: AuthenticatedUser,
    dto: CreatePaymentIntentDto,
    idempotencyKey?: string,
    correlationId?: string,
  ): Promise<PaymentRecord> {
    const effectiveKey =
      idempotencyKey?.trim() || `intent:${user.userId}:${dto.orderId}`;

    const existing = await this.paymentRepo.findByIdempotencyKey(effectiveKey);
    if (existing) {
      if (existing.userId === user.userId) {
        return existing;
      }
      throw new ConflictException(
        'Idempotency key is already associated with another user',
      );
    }

    const order = await this.orderClient.getOrderById(
      dto.orderId,
      user,
      correlationId,
    );
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.status !== 'STOCK_RESERVED') {
      throw new BadRequestException(
        `Order must be in STOCK_RESERVED status to initiate payment (current: ${order.status})`,
      );
    }

    const gatewayResult = await this.paymentGateway.createPaymentIntent({
      orderId: order.id,
      userId: user.userId,
      amountCents: order.totalAmountCents,
      currency: order.currency,
      idempotencyKey: effectiveKey,
    });

    return this.paymentRepo.createPayment({
      orderId: order.id,
      userId: user.userId,
      amountCents: order.totalAmountCents,
      currency: order.currency,
      status: gatewayResult.status,
      provider: gatewayResult.provider,
      providerPaymentIntentId: gatewayResult.providerPaymentIntentId,
      clientSecret: gatewayResult.clientSecret,
      idempotencyKey: effectiveKey,
    });
  }

  async getPaymentById(
    user: AuthenticatedUser,
    paymentId: string,
  ): Promise<PaymentRecord> {
    const payment = await this.paymentRepo.findById(paymentId);
    if (
      !payment ||
      (user.role !== USER_ROLES.ADMIN && payment.userId !== user.userId)
    ) {
      throw new NotFoundException('Payment not found');
    }
    return payment;
  }

  async getPaymentsByOrderId(
    user: AuthenticatedUser,
    orderId: string,
  ): Promise<PaymentRecord[]> {
    const payments = await this.paymentRepo.findByOrderId(orderId);
    if (user.role === USER_ROLES.ADMIN) {
      return payments;
    }
    return payments.filter((payment) => payment.userId === user.userId);
  }

  async handleWebhook(
    rawBody: Buffer,
    signature: string,
    correlationId?: string,
  ): Promise<WebhookResult> {
    const event = this.paymentGateway.verifyWebhookSignature(rawBody, signature);

    if (event.type === 'ignored') {
      return { received: true };
    }

    const alreadyProcessed = await this.paymentRepo.hasProcessedProviderEvent(
      event.providerEventId,
    );
    if (alreadyProcessed) {
      return { received: true, duplicate: true };
    }

    const payment = await this.paymentRepo.findByProviderIntentId(
      event.providerPaymentIntentId,
    );
    if (!payment) {
      this.logger.warn(
        `Ignoring webhook event ${event.providerEventId}: payment not found for intent ${event.providerPaymentIntentId}`,
      );
      return { received: true };
    }

    const now = new Date().toISOString();
    const effectiveCorrelationId = correlationId ?? randomUUID();

    if (event.type === 'payment_intent.succeeded') {
      if (payment.status === 'SUCCEEDED') {
        return { received: true, duplicate: true };
      }

      const succeededPayload: PaymentSucceededPayload = {
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        providerReference: payment.providerPaymentIntentId,
        paidAt: now,
      };

      await this.paymentRepo.recordOutcomeWithOutbox({
        paymentId: payment.id,
        nextStatus: 'SUCCEEDED',
        transactionType: 'CHARGE_SUCCEEDED',
        providerEventId: event.providerEventId,
        amountCents: payment.amountCents,
        rawMetadata: event.rawMetadata,
        outboxEvent: {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          eventType: ROUTING_KEYS.PAYMENT_SUCCEEDED,
          correlationId: effectiveCorrelationId,
          payload: { ...succeededPayload },
        },
      });

      return { received: true };
    }

    if (event.type === 'payment_intent.payment_failed') {
      const failureReason = event.failureReason ?? 'Payment failed at provider';
      const failedPayload: PaymentFailedPayload = {
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        reason: failureReason,
        failedAt: now,
      };

      await this.paymentRepo.recordOutcomeWithOutbox({
        paymentId: payment.id,
        nextStatus: 'FAILED',
        transactionType: 'CHARGE_FAILED',
        providerEventId: event.providerEventId,
        amountCents: payment.amountCents,
        failureReason,
        rawMetadata: event.rawMetadata,
        outboxEvent: {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          eventType: ROUTING_KEYS.PAYMENT_FAILED,
          correlationId: effectiveCorrelationId,
          payload: { ...failedPayload },
        },
      });

      return { received: true };
    }

    return { received: true };
  }

  async simulateOutcome(
    user: AuthenticatedUser,
    paymentId: string,
    dto: SimulatePaymentDto,
    correlationId?: string,
  ): Promise<PaymentRecord> {
    if (
      this.config.nodeEnv === 'production' ||
      this.config.activeProvider !== 'MOCK'
    ) {
      throw new ForbiddenException(
        'Payment simulation is only available in non-production MOCK mode',
      );
    }

    const payment = await this.getPaymentById(user, paymentId);

    if (
      payment.status === 'SUCCEEDED' ||
      payment.status === 'FAILED' ||
      payment.status === 'REFUNDED'
    ) {
      throw new BadRequestException(
        `Payment cannot be simulated in its current status (${payment.status})`,
      );
    }

    const now = new Date().toISOString();
    const providerEventId = `evt_mock_${randomUUID()}`;
    const effectiveCorrelationId = correlationId ?? randomUUID();

    if (dto.outcome === 'succeeded') {
      const succeededPayload: PaymentSucceededPayload = {
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        providerReference: payment.providerPaymentIntentId,
        paidAt: now,
      };

      const updated = await this.paymentRepo.recordOutcomeWithOutbox({
        paymentId: payment.id,
        nextStatus: 'SUCCEEDED',
        transactionType: 'CHARGE_SUCCEEDED',
        providerEventId,
        amountCents: payment.amountCents,
        rawMetadata: {
          simulated: true,
          triggeredBy: user.userId,
        },
        outboxEvent: {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          eventType: ROUTING_KEYS.PAYMENT_SUCCEEDED,
          correlationId: effectiveCorrelationId,
          payload: { ...succeededPayload },
        },
      });

      if (!updated) {
        throw new NotFoundException('Payment not found');
      }

      return updated;
    }

    const failureReason =
      dto.failureReason?.trim() || 'Simulated payment failure';
    const failedPayload: PaymentFailedPayload = {
      paymentId: payment.id,
      orderId: payment.orderId,
      userId: payment.userId,
      amountCents: payment.amountCents,
      currency: payment.currency,
      reason: failureReason,
      failedAt: now,
    };

    const updated = await this.paymentRepo.recordOutcomeWithOutbox({
      paymentId: payment.id,
      nextStatus: 'FAILED',
      transactionType: 'CHARGE_FAILED',
      providerEventId,
      amountCents: payment.amountCents,
      failureReason,
      rawMetadata: {
        simulated: true,
        triggeredBy: user.userId,
        failureReason,
      },
      outboxEvent: {
        aggregateType: 'Payment',
        aggregateId: payment.id,
        eventType: ROUTING_KEYS.PAYMENT_FAILED,
        correlationId: effectiveCorrelationId,
        payload: { ...failedPayload },
      },
    });

    if (!updated) {
      throw new NotFoundException('Payment not found');
    }

    return updated;
  }

  async refundPayment(
    admin: AuthenticatedUser,
    paymentId: string,
    dto: RefundPaymentDto,
  ): Promise<PaymentRecord> {
    const payment = await this.paymentRepo.findById(paymentId);
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    if (payment.status !== 'SUCCEEDED') {
      throw new BadRequestException('Only SUCCEEDED payments can be refunded');
    }

    const refundAmount = dto.amountCents ?? payment.amountCents;
    if (refundAmount > payment.amountCents) {
      throw new BadRequestException(
        'Refund amount cannot exceed original payment amount',
      );
    }

    const refund = await this.paymentGateway.refundPayment(
      payment.providerPaymentIntentId,
      refundAmount,
    );

    const updated = await this.paymentRepo.recordOutcomeWithOutbox({
      paymentId: payment.id,
      nextStatus: 'REFUNDED',
      transactionType: 'REFUND',
      providerEventId: refund.refundId,
      amountCents: refundAmount,
      rawMetadata: {
        refundedBy: admin.userId,
        reason: dto.reason,
      },
    });

    if (!updated) {
      throw new NotFoundException('Payment not found');
    }

    return updated;
  }
}
