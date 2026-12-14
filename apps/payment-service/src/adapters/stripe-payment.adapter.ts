import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import CircuitBreaker from 'opossum';
import Stripe from 'stripe';
import { withExponentialBackoff } from '@ecommerce/common';
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import type {
  CreateIntentGatewayInput,
  CreateIntentGatewayResult,
  NormalizedWebhookEvent,
  PaymentGatewayPort,
  RefundGatewayResult,
} from '../ports/payment-gateway.port';

interface RefundRequest {
  providerPaymentIntentId: string;
  amountCents?: number;
}

const STRIPE_BREAKER_NAME = 'stripe-payment-gateway';

function isRetryableStripeError(error: unknown): boolean {
  if (error instanceof Stripe.errors.StripeError) {
    if (error.statusCode === undefined) {
      return true;
    }
    return error.statusCode === 429 || error.statusCode >= 500;
  }
  return true;
}

function toPlainMetadata(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

@Injectable()
export class StripePaymentAdapter
  implements PaymentGatewayPort, OnApplicationShutdown
{
  readonly provider = 'STRIPE' as const;

  private readonly logger = new Logger(StripePaymentAdapter.name);
  private readonly stripe: Stripe;
  private readonly createIntentBreaker: CircuitBreaker<
    [CreateIntentGatewayInput],
    CreateIntentGatewayResult
  >;
  private readonly refundBreaker: CircuitBreaker<
    [RefundRequest],
    RefundGatewayResult
  >;

  constructor(
    @Inject(PAYMENT_CONFIG)
    private readonly config: PaymentConfig,
  ) {
    const apiKey =
      this.config.stripeSecretKey.length > 0
        ? this.config.stripeSecretKey
        : 'sk_test_unconfigured';

    this.stripe = new Stripe(apiKey);

    this.createIntentBreaker = new CircuitBreaker<
      [CreateIntentGatewayInput],
      CreateIntentGatewayResult
    >((input: CreateIntentGatewayInput) => this.executeCreateIntent(input), {
      name: `${STRIPE_BREAKER_NAME}:create-intent`,
      timeout: 10_000,
      errorThresholdPercentage: 50,
      resetTimeout: 30_000,
      volumeThreshold: 5,
    });

    this.refundBreaker = new CircuitBreaker<
      [RefundRequest],
      RefundGatewayResult
    >((req: RefundRequest) => this.executeRefund(req), {
      name: `${STRIPE_BREAKER_NAME}:refund`,
      timeout: 10_000,
      errorThresholdPercentage: 50,
      resetTimeout: 30_000,
      volumeThreshold: 5,
    });

    for (const breaker of [this.createIntentBreaker, this.refundBreaker]) {
      breaker.on('open', () => {
        this.logger.warn(`Circuit breaker OPEN for "${breaker.name}"`);
      });
      breaker.on('halfOpen', () => {
        this.logger.log(`Circuit breaker HALF-OPEN for "${breaker.name}"`);
      });
      breaker.on('close', () => {
        this.logger.log(`Circuit breaker CLOSED for "${breaker.name}"`);
      });
    }
  }

  onApplicationShutdown(): void {
    this.createIntentBreaker.shutdown();
    this.refundBreaker.shutdown();
  }

  async createPaymentIntent(
    input: CreateIntentGatewayInput,
  ): Promise<CreateIntentGatewayResult> {
    try {
      return await this.createIntentBreaker.fire(input);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Stripe createPaymentIntent failed: ${message}`);
      throw new ServiceUnavailableException(
        'Payment gateway is temporarily unavailable',
      );
    }
  }

  async refundPayment(
    providerPaymentIntentId: string,
    amountCents?: number,
  ): Promise<RefundGatewayResult> {
    try {
      return await this.refundBreaker.fire({
        providerPaymentIntentId,
        ...(amountCents !== undefined ? { amountCents } : {}),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Stripe refundPayment failed: ${message}`);
      throw new ServiceUnavailableException(
        'Payment gateway refund is temporarily unavailable',
      );
    }
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    signature: string,
  ): NormalizedWebhookEvent {
    if (!this.config.stripeWebhookSecret) {
      throw new BadRequestException('Stripe webhook secret is not configured');
    }
    if (!signature) {
      throw new BadRequestException('Missing Stripe webhook signature header');
    }

    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        rawBody,
        signature,
        this.config.stripeWebhookSecret,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Stripe webhook signature verification failed: ${message}`);
      throw new BadRequestException('Invalid Stripe webhook signature');
    }

    const rawMetadata = toPlainMetadata(event.data.object);

    switch (event.type) {
      case 'payment_intent.succeeded': {
        const intent = event.data.object;
        return {
          providerEventId: event.id,
          type: 'payment_intent.succeeded',
          providerPaymentIntentId: intent.id,
          rawMetadata,
        };
      }
      case 'payment_intent.payment_failed': {
        const intent = event.data.object;
        return {
          providerEventId: event.id,
          type: 'payment_intent.payment_failed',
          providerPaymentIntentId: intent.id,
          failureReason:
            intent.last_payment_error?.message ?? 'Payment failed at Stripe',
          rawMetadata,
        };
      }
      case 'charge.refunded': {
        const charge = event.data.object;
        const intentId =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : (charge.payment_intent?.id ?? '');
        return {
          providerEventId: event.id,
          type: 'charge.refunded',
          providerPaymentIntentId: intentId,
          rawMetadata,
        };
      }
      default:
        return {
          providerEventId: event.id,
          type: 'ignored',
          providerPaymentIntentId: '',
          rawMetadata,
        };
    }
  }

  private async executeCreateIntent(
    input: CreateIntentGatewayInput,
  ): Promise<CreateIntentGatewayResult> {
    const intent = await withExponentialBackoff(
      () =>
        this.stripe.paymentIntents.create(
          {
            amount: input.amountCents,
            currency: input.currency.toLowerCase(),
            metadata: {
              orderId: input.orderId,
              userId: input.userId,
            },
            automatic_payment_methods: { enabled: true },
          },
          {
            idempotencyKey: input.idempotencyKey,
          },
        ),
      {
        maxAttempts: 3,
        baseDelayMs: 250,
        maxDelayMs: 2000,
        shouldRetry: isRetryableStripeError,
      },
    );

    if (!intent.client_secret) {
      throw new Error('Stripe PaymentIntent did not return a client_secret');
    }

    return {
      provider: 'STRIPE',
      providerPaymentIntentId: intent.id,
      clientSecret: intent.client_secret,
      status: intent.status === 'processing' ? 'PROCESSING' : 'PENDING',
    };
  }

  private async executeRefund(
    req: RefundRequest,
  ): Promise<RefundGatewayResult> {
    const refund = await withExponentialBackoff(
      () =>
        this.stripe.refunds.create({
          payment_intent: req.providerPaymentIntentId,
          ...(req.amountCents !== undefined ? { amount: req.amountCents } : {}),
        }),
      {
        maxAttempts: 3,
        baseDelayMs: 250,
        maxDelayMs: 2000,
        shouldRetry: isRetryableStripeError,
      },
    );

    return {
      refundId: refund.id,
      status: refund.status ?? 'pending',
      amountCents: refund.amount,
    };
  }
}
