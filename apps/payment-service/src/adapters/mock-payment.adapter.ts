import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import type {
  CreateIntentGatewayInput,
  CreateIntentGatewayResult,
  NormalizedWebhookEvent,
  NormalizedWebhookEventType,
  PaymentGatewayPort,
  RefundGatewayResult,
} from '../ports/payment-gateway.port';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeEventType(rawType: unknown): NormalizedWebhookEventType {
  if (
    rawType === 'payment_intent.succeeded' ||
    rawType === 'payment_intent.payment_failed' ||
    rawType === 'charge.refunded'
  ) {
    return rawType;
  }
  return 'ignored';
}

function safeCompareHex(expectedHex: string, candidateHex: string): boolean {
  const expected = Buffer.from(expectedHex, 'utf8');
  const candidate = Buffer.from(candidateHex, 'utf8');
  if (expected.length !== candidate.length) {
    return false;
  }
  return timingSafeEqual(expected, candidate);
}

function verifyHmacSignature(
  rawBody: Buffer,
  signature: string,
  secret: string,
): boolean {
  const trimmed = signature.trim();
  if (!trimmed) {
    return false;
  }

  // Support Stripe-style "t=<timestamp>,v1=<hex>" header format as well as plain/sha256=<hex>
  if (trimmed.includes('t=') && trimmed.includes('v1=')) {
    const parts = trimmed.split(',').reduce<Record<string, string>>((acc, part) => {
      const [key, val] = part.split('=');
      if (key && val) {
        acc[key.trim()] = val.trim();
      }
      return acc;
    }, {});

    const timestamp = parts['t'];
    const v1 = parts['v1'];
    if (!timestamp || !v1) {
      return false;
    }

    const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
    const expected = createHmac('sha256', secret)
      .update(signedPayload)
      .digest('hex');
    return safeCompareHex(expected, v1);
  }

  const candidateHex = trimmed.startsWith('sha256=')
    ? trimmed.slice('sha256='.length)
    : trimmed;

  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeCompareHex(expected, candidateHex);
}

@Injectable()
export class MockPaymentAdapter implements PaymentGatewayPort {
  readonly provider = 'MOCK' as const;

  constructor(
    @Inject(PAYMENT_CONFIG)
    private readonly config: PaymentConfig,
  ) {}

  async createPaymentIntent(
    _input: CreateIntentGatewayInput,
  ): Promise<CreateIntentGatewayResult> {
    const providerPaymentIntentId = `pi_mock_${randomUUID()}`;
    const secretSuffix = randomBytes(12).toString('hex');
    const clientSecret = `${providerPaymentIntentId}_secret_${secretSuffix}`;

    return {
      provider: 'MOCK',
      providerPaymentIntentId,
      clientSecret,
      status: 'PENDING',
    };
  }

  async refundPayment(
    _providerPaymentIntentId: string,
    amountCents?: number,
  ): Promise<RefundGatewayResult> {
    return {
      refundId: `re_mock_${randomUUID()}`,
      status: 'succeeded',
      amountCents: amountCents ?? 0,
    };
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    signature: string,
  ): NormalizedWebhookEvent {
    const secret = this.config.stripeWebhookSecret.trim();
    const enforceSignature =
      secret.length > 0 && !secret.includes('replace_with');

    if (enforceSignature && !verifyHmacSignature(rawBody, signature, secret)) {
      throw new BadRequestException('Invalid mock webhook signature');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid JSON webhook payload');
    }

    if (!isRecord(parsed)) {
      throw new BadRequestException('Webhook payload must be a JSON object');
    }

    const eventType = normalizeEventType(parsed['type']);
    const providerEventId =
      typeof parsed['id'] === 'string' && parsed['id'].length > 0
        ? parsed['id']
        : typeof parsed['providerEventId'] === 'string' &&
            parsed['providerEventId'].length > 0
          ? parsed['providerEventId']
          : `evt_mock_${randomUUID()}`;

    const dataObj =
      isRecord(parsed['data']) && isRecord(parsed['data']['object'])
        ? parsed['data']['object']
        : undefined;

    let providerPaymentIntentId = '';
    if (typeof parsed['providerPaymentIntentId'] === 'string') {
      providerPaymentIntentId = parsed['providerPaymentIntentId'];
    } else if (dataObj) {
      if (typeof dataObj['payment_intent'] === 'string') {
        providerPaymentIntentId = dataObj['payment_intent'];
      } else if (typeof dataObj['id'] === 'string') {
        providerPaymentIntentId = dataObj['id'];
      }
    }

    let failureReason: string | undefined;
    if (typeof parsed['failureReason'] === 'string') {
      failureReason = parsed['failureReason'];
    } else if (
      dataObj &&
      isRecord(dataObj['last_payment_error']) &&
      typeof dataObj['last_payment_error']['message'] === 'string'
    ) {
      failureReason = dataObj['last_payment_error']['message'];
    }

    return {
      providerEventId,
      type: eventType,
      providerPaymentIntentId,
      ...(failureReason !== undefined ? { failureReason } : {}),
      rawMetadata: dataObj ?? parsed,
    };
  }
}
