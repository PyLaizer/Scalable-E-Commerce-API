export const PAYMENT_GATEWAY_PORT = Symbol('PAYMENT_GATEWAY_PORT');

export interface CreateIntentGatewayInput {
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
  idempotencyKey: string;
}

export interface CreateIntentGatewayResult {
  provider: 'STRIPE' | 'MOCK';
  providerPaymentIntentId: string;
  clientSecret: string;
  status: 'PENDING' | 'PROCESSING';
}

export interface RefundGatewayResult {
  refundId: string;
  status: string;
  amountCents: number;
}

export type NormalizedWebhookEventType =
  | 'payment_intent.succeeded'
  | 'payment_intent.payment_failed'
  | 'charge.refunded'
  | 'ignored';

export interface NormalizedWebhookEvent {
  providerEventId: string;
  type: NormalizedWebhookEventType;
  providerPaymentIntentId: string;
  failureReason?: string;
  rawMetadata: Record<string, unknown>;
}

export interface PaymentGatewayPort {
  readonly provider: 'STRIPE' | 'MOCK';

  createPaymentIntent(
    input: CreateIntentGatewayInput,
  ): Promise<CreateIntentGatewayResult>;

  refundPayment(
    providerPaymentIntentId: string,
    amountCents?: number,
  ): Promise<RefundGatewayResult>;

  verifyWebhookSignature(
    rawBody: Buffer,
    signature: string,
  ): NormalizedWebhookEvent;
}
