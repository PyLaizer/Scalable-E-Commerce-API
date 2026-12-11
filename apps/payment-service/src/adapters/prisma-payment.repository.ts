import { Injectable } from '@nestjs/common';
import type {
  PaymentProvider,
  PaymentStatus,
  Prisma,
  TransactionType,
} from '../generated/prisma';
import type {
  CreatePaymentInput,
  PaymentProviderType,
  PaymentRecord,
  PaymentRepositoryPort,
  PaymentStatusType,
  PaymentTransactionRecord,
  RecordPaymentOutcomeInput,
  TransactionTypeName,
} from '../ports/payment-repository.port';
import { PrismaService } from '../prisma/prisma.service';

const PAYMENT_INCLUDE = {
  transactions: {
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

type PrismaPaymentWithTransactions = Prisma.PaymentGetPayload<{
  include: typeof PAYMENT_INCLUDE;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTransactionRecord(
  tx: PrismaPaymentWithTransactions['transactions'][number],
): PaymentTransactionRecord {
  return {
    id: tx.id,
    paymentId: tx.paymentId,
    type: tx.type as TransactionTypeName,
    providerEventId: tx.providerEventId,
    amountCents: tx.amountCents,
    status: tx.status,
    rawMetadata: isRecord(tx.rawMetadata) ? tx.rawMetadata : null,
    createdAt: tx.createdAt,
  };
}

function toPaymentRecord(payment: PrismaPaymentWithTransactions): PaymentRecord {
  return {
    id: payment.id,
    orderId: payment.orderId,
    userId: payment.userId,
    amountCents: payment.amountCents,
    currency: payment.currency,
    status: payment.status as PaymentStatusType,
    provider: payment.provider as PaymentProviderType,
    providerPaymentIntentId: payment.providerPaymentIntentId,
    clientSecret: payment.clientSecret,
    idempotencyKey: payment.idempotencyKey,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
    transactions: payment.transactions.map(toTransactionRecord),
  };
}

@Injectable()
export class PrismaPaymentRepository implements PaymentRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findById(paymentId: string): Promise<PaymentRecord | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: PAYMENT_INCLUDE,
    });
    return payment ? toPaymentRecord(payment) : null;
  }

  async findByOrderId(orderId: string): Promise<PaymentRecord[]> {
    const payments = await this.prisma.payment.findMany({
      where: { orderId },
      include: PAYMENT_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return payments.map(toPaymentRecord);
  }

  async findByIdempotencyKey(key: string): Promise<PaymentRecord | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { idempotencyKey: key },
      include: PAYMENT_INCLUDE,
    });
    return payment ? toPaymentRecord(payment) : null;
  }

  async findByProviderIntentId(intentId: string): Promise<PaymentRecord | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { providerPaymentIntentId: intentId },
      include: PAYMENT_INCLUDE,
    });
    return payment ? toPaymentRecord(payment) : null;
  }

  async hasProcessedProviderEvent(providerEventId: string): Promise<boolean> {
    const existing = await this.prisma.paymentTransaction.findUnique({
      where: { providerEventId },
      select: { id: true },
    });
    return existing !== null;
  }

  async createPayment(input: CreatePaymentInput): Promise<PaymentRecord> {
    const created = await this.prisma.$transaction(async (tx) => {
      return tx.payment.create({
        data: {
          orderId: input.orderId,
          userId: input.userId,
          amountCents: input.amountCents,
          currency: input.currency,
          status: input.status as PaymentStatus,
          provider: input.provider as PaymentProvider,
          providerPaymentIntentId: input.providerPaymentIntentId,
          clientSecret: input.clientSecret ?? null,
          idempotencyKey: input.idempotencyKey,
          transactions: {
            create: {
              type: 'INTENT_CREATED',
              amountCents: input.amountCents,
              status: input.status,
              ...(input.rawMetadata !== undefined
                ? {
                    rawMetadata:
                      input.rawMetadata as unknown as Prisma.InputJsonValue,
                  }
                : {}),
            },
          },
        },
        include: PAYMENT_INCLUDE,
      });
    });

    return toPaymentRecord(created);
  }

  async recordOutcomeWithOutbox(
    input: RecordPaymentOutcomeInput,
  ): Promise<PaymentRecord | null> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.payment.findUnique({
        where: { id: input.paymentId },
        select: { id: true },
      });

      if (!existing) {
        return null;
      }

      await tx.payment.update({
        where: { id: input.paymentId },
        data: {
          status: input.nextStatus as PaymentStatus,
          ...(input.failureReason !== undefined
            ? { failureReason: input.failureReason }
            : {}),
        },
      });

      await tx.paymentTransaction.create({
        data: {
          paymentId: input.paymentId,
          type: input.transactionType as TransactionType,
          providerEventId: input.providerEventId,
          amountCents: input.amountCents,
          status: input.nextStatus,
          ...(input.rawMetadata !== undefined
            ? {
                rawMetadata:
                  input.rawMetadata as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });

      if (input.outboxEvent) {
        await tx.outboxEvent.create({
          data: {
            aggregateType: input.outboxEvent.aggregateType,
            aggregateId: input.outboxEvent.aggregateId,
            eventType: input.outboxEvent.eventType,
            correlationId: input.outboxEvent.correlationId,
            payload: input.outboxEvent
              .payload as unknown as Prisma.InputJsonValue,
          },
        });
      }

      return tx.payment.findUnique({
        where: { id: input.paymentId },
        include: PAYMENT_INCLUDE,
      });
    });

    return updated ? toPaymentRecord(updated) : null;
  }
}
