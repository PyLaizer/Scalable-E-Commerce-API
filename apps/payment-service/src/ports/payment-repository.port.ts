import type { RoutingKey } from '@ecommerce/contracts';

export const PAYMENT_REPOSITORY_PORT = Symbol('PAYMENT_REPOSITORY_PORT');

export type PaymentStatusType =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'REFUNDED';

export type PaymentProviderType = 'STRIPE' | 'MOCK';

export type TransactionTypeName =
  | 'INTENT_CREATED'
  | 'CHARGE_SUCCEEDED'
  | 'CHARGE_FAILED'
  | 'REFUND';

export interface PaymentTransactionRecord {
  id: string;
  paymentId: string;
  type: TransactionTypeName;
  providerEventId: string | null;
  amountCents: number;
  status: string;
  rawMetadata: Record<string, unknown> | null;
  createdAt: Date;
}

export interface PaymentRecord {
  id: string;
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
  status: PaymentStatusType;
  provider: PaymentProviderType;
  providerPaymentIntentId: string;
  clientSecret: string | null;
  idempotencyKey: string;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  transactions: PaymentTransactionRecord[];
}

export interface OutboxEventInput {
  aggregateType: string;
  aggregateId: string;
  eventType: RoutingKey;
  correlationId: string;
  payload: Record<string, unknown>;
}

export interface CreatePaymentInput {
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
  status: PaymentStatusType;
  provider: PaymentProviderType;
  providerPaymentIntentId: string;
  clientSecret?: string | null;
  idempotencyKey: string;
  rawMetadata?: Record<string, unknown>;
}

export interface RecordPaymentOutcomeInput {
  paymentId: string;
  nextStatus: PaymentStatusType;
  transactionType: TransactionTypeName;
  providerEventId: string;
  amountCents: number;
  failureReason?: string;
  rawMetadata?: Record<string, unknown>;
  outboxEvent?: OutboxEventInput;
}

export interface PaymentRepositoryPort {
  findById(paymentId: string): Promise<PaymentRecord | null>;
  findByOrderId(orderId: string): Promise<PaymentRecord[]>;
  findByIdempotencyKey(key: string): Promise<PaymentRecord | null>;
  findByProviderIntentId(intentId: string): Promise<PaymentRecord | null>;
  hasProcessedProviderEvent(providerEventId: string): Promise<boolean>;
  createPayment(input: CreatePaymentInput): Promise<PaymentRecord>;
  recordOutcomeWithOutbox(
    input: RecordPaymentOutcomeInput,
  ): Promise<PaymentRecord | null>;
}
