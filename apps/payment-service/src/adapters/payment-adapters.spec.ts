import { createHmac } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import Stripe from 'stripe';
import {
  resolveActiveProvider,
  type PaymentConfig,
} from '../config/payment.config';
import { MockPaymentAdapter } from './mock-payment.adapter';
import { StripePaymentAdapter } from './stripe-payment.adapter';

function createConfig(overrides: Partial<PaymentConfig> = {}): PaymentConfig {
  return {
    port: 3005,
    nodeEnv: 'test',
    logLevel: 'silent',
    databaseUrl: 'postgresql://postgres:postgres@localhost:5433/payments_db',
    consulHost: 'localhost',
    consulPort: 8500,
    rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
    orderServiceFallbackUrl: 'http://localhost:3004',
    paymentProviderMode: 'auto',
    activeProvider: 'MOCK',
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    outboxPollIntervalMs: 2000,
    outboxMaxAttempts: 5,
    ...overrides,
  };
}

describe('resolveActiveProvider', () => {
  it('returns MOCK when mode is mock even with a valid Stripe key', () => {
    expect(resolveActiveProvider('mock', 'sk_test_1234567890')).toBe('MOCK');
  });

  it('returns STRIPE when mode is stripe even without a key', () => {
    expect(resolveActiveProvider('stripe', '')).toBe('STRIPE');
  });

  it('returns STRIPE in auto mode when key starts with sk_ and is not a placeholder', () => {
    expect(resolveActiveProvider('auto', 'sk_test_51RealKeyValue')).toBe(
      'STRIPE',
    );
    expect(resolveActiveProvider('auto', 'sk_live_51RealLiveKey')).toBe(
      'STRIPE',
    );
  });

  it('returns MOCK in auto mode when key is empty, placeholder, or invalid prefix', () => {
    expect(resolveActiveProvider('auto', '')).toBe('MOCK');
    expect(resolveActiveProvider('auto', undefined)).toBe('MOCK');
    expect(
      resolveActiveProvider('auto', 'sk_test_replace_with_stripe_key'),
    ).toBe('MOCK');
    expect(resolveActiveProvider('auto', 'pk_test_not_secret')).toBe('MOCK');
  });
});

describe('MockPaymentAdapter', () => {
  it('creates a deterministic-format mock PaymentIntent with pi_mock_ prefix and client secret', async () => {
    const adapter = new MockPaymentAdapter(createConfig());

    const result = await adapter.createPaymentIntent({
      orderId: 'order-1',
      userId: 'user-1',
      amountCents: 4999,
      currency: 'USD',
      idempotencyKey: 'idem-1',
    });

    expect(adapter.provider).toBe('MOCK');
    expect(result.provider).toBe('MOCK');
    expect(result.status).toBe('PENDING');
    expect(result.providerPaymentIntentId).toMatch(/^pi_mock_/);
    expect(result.clientSecret).toMatch(
      new RegExp(`^${result.providerPaymentIntentId}_secret_[0-9a-f]{24}$`),
    );
  });

  it('creates a mock refund result', async () => {
    const adapter = new MockPaymentAdapter(createConfig());

    const refund = await adapter.refundPayment('pi_mock_abc', 2500);

    expect(refund.refundId).toMatch(/^re_mock_/);
    expect(refund.status).toBe('succeeded');
    expect(refund.amountCents).toBe(2500);
  });

  it('parses mock webhook payload without secret when webhook secret is unconfigured', () => {
    const adapter = new MockPaymentAdapter(
      createConfig({ stripeWebhookSecret: '' }),
    );
    const payload = Buffer.from(
      JSON.stringify({
        id: 'evt_mock_1',
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: 'pi_mock_123',
            amount: 5000,
          },
        },
      }),
      'utf8',
    );

    const event = adapter.verifyWebhookSignature(payload, '');

    expect(event.providerEventId).toBe('evt_mock_1');
    expect(event.type).toBe('payment_intent.succeeded');
    expect(event.providerPaymentIntentId).toBe('pi_mock_123');
    expect(event.rawMetadata).toEqual({ id: 'pi_mock_123', amount: 5000 });
  });

  it('verifies HMAC signature when webhook secret is configured and rejects invalid signatures', () => {
    const secret = 'whsec_mock_secret_123';
    const adapter = new MockPaymentAdapter(
      createConfig({ stripeWebhookSecret: secret }),
    );
    const payload = Buffer.from(
      JSON.stringify({
        id: 'evt_mock_2',
        type: 'payment_intent.payment_failed',
        providerPaymentIntentId: 'pi_mock_456',
        failureReason: 'Card declined',
      }),
      'utf8',
    );

    const validSignature = createHmac('sha256', secret)
      .update(payload)
      .digest('hex');

    const event = adapter.verifyWebhookSignature(payload, validSignature);
    expect(event.providerEventId).toBe('evt_mock_2');
    expect(event.type).toBe('payment_intent.payment_failed');
    expect(event.providerPaymentIntentId).toBe('pi_mock_456');
    expect(event.failureReason).toBe('Card declined');

    expect(() =>
      adapter.verifyWebhookSignature(payload, 'invalid-signature'),
    ).toThrow(BadRequestException);
  });

  it('throws BadRequestException on malformed JSON payload', () => {
    const adapter = new MockPaymentAdapter(createConfig());

    expect(() =>
      adapter.verifyWebhookSignature(Buffer.from('{not-json', 'utf8'), ''),
    ).toThrow(BadRequestException);
  });
});

describe('StripePaymentAdapter.verifyWebhookSignature', () => {
  const webhookSecret = 'whsec_test_stripe_secret_value';

  it('verifies a valid Stripe webhook signature and normalizes payment_intent.succeeded', () => {
    const adapter = new StripePaymentAdapter(
      createConfig({
        activeProvider: 'STRIPE',
        stripeSecretKey: 'sk_test_123456',
        stripeWebhookSecret: webhookSecret,
      }),
    );

    const payloadString = JSON.stringify({
      id: 'evt_stripe_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_stripe_999',
          object: 'payment_intent',
          amount: 12000,
          currency: 'usd',
        },
      },
    });

    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: payloadString,
      secret: webhookSecret,
    });

    const event = adapter.verifyWebhookSignature(
      Buffer.from(payloadString, 'utf8'),
      signature,
    );

    expect(event.providerEventId).toBe('evt_stripe_1');
    expect(event.type).toBe('payment_intent.succeeded');
    expect(event.providerPaymentIntentId).toBe('pi_stripe_999');

    adapter.onApplicationShutdown();
  });

  it('normalizes payment_intent.payment_failed with failureReason', () => {
    const adapter = new StripePaymentAdapter(
      createConfig({
        activeProvider: 'STRIPE',
        stripeSecretKey: 'sk_test_123456',
        stripeWebhookSecret: webhookSecret,
      }),
    );

    const payloadString = JSON.stringify({
      id: 'evt_stripe_2',
      object: 'event',
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: 'pi_stripe_888',
          object: 'payment_intent',
          last_payment_error: {
            message: 'Insufficient funds',
          },
        },
      },
    });

    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: payloadString,
      secret: webhookSecret,
    });

    const event = adapter.verifyWebhookSignature(
      Buffer.from(payloadString, 'utf8'),
      signature,
    );

    expect(event.providerEventId).toBe('evt_stripe_2');
    expect(event.type).toBe('payment_intent.payment_failed');
    expect(event.providerPaymentIntentId).toBe('pi_stripe_888');
    expect(event.failureReason).toBe('Insufficient funds');

    adapter.onApplicationShutdown();
  });

  it('throws BadRequestException when Stripe signature is invalid or missing', () => {
    const adapter = new StripePaymentAdapter(
      createConfig({
        activeProvider: 'STRIPE',
        stripeSecretKey: 'sk_test_123456',
        stripeWebhookSecret: webhookSecret,
      }),
    );

    const rawBody = Buffer.from(
      JSON.stringify({ id: 'evt_bad', type: 'payment_intent.succeeded' }),
      'utf8',
    );

    expect(() => adapter.verifyWebhookSignature(rawBody, '')).toThrow(
      BadRequestException,
    );
    expect(() =>
      adapter.verifyWebhookSignature(rawBody, 't=12345,v1=badsignature'),
    ).toThrow(BadRequestException);

    adapter.onApplicationShutdown();
  });

  it('throws BadRequestException when stripeWebhookSecret is not configured', () => {
    const adapter = new StripePaymentAdapter(
      createConfig({
        activeProvider: 'STRIPE',
        stripeSecretKey: 'sk_test_123456',
        stripeWebhookSecret: '',
      }),
    );

    expect(() =>
      adapter.verifyWebhookSignature(Buffer.from('{}', 'utf8'), 't=1,v1=abc'),
    ).toThrow(BadRequestException);

    adapter.onApplicationShutdown();
  });
});
