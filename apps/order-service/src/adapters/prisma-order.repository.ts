import { Injectable } from '@nestjs/common';
import type { PaginatedResponse } from '@ecommerce/contracts';
import type { OrderStatus, Prisma } from '../generated/prisma';
import type { OrderStatusType } from '../domain/order-state-machine';
import type {
  CreateOrderWithOutboxInput,
  ListOrdersParams,
  OrderItemRecord,
  OrderRecord,
  OrderRepositoryPort,
  OrderStatusHistoryRecord,
  ShippingAddressSnapshot,
  TransitionOrderWithOutboxInput,
} from '../ports/order-repository.port';
import { PrismaService } from '../prisma/prisma.service';

const ORDER_INCLUDE = {
  items: true,
  statusHistory: {
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

type PrismaOrderWithRelations = Prisma.OrderGetPayload<{
  include: typeof ORDER_INCLUDE;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toShippingAddressSnapshot(
  raw: Prisma.JsonValue,
): ShippingAddressSnapshot {
  if (!isRecord(raw)) {
    return {
      fullName: '',
      line1: '',
      city: '',
      postalCode: '',
      country: '',
    };
  }

  const fullName = typeof raw['fullName'] === 'string' ? raw['fullName'] : '';
  const line1 = typeof raw['line1'] === 'string' ? raw['line1'] : '';
  const line2 = typeof raw['line2'] === 'string' ? raw['line2'] : undefined;
  const city = typeof raw['city'] === 'string' ? raw['city'] : '';
  const state = typeof raw['state'] === 'string' ? raw['state'] : undefined;
  const postalCode =
    typeof raw['postalCode'] === 'string' ? raw['postalCode'] : '';
  const country = typeof raw['country'] === 'string' ? raw['country'] : '';
  const phone = typeof raw['phone'] === 'string' ? raw['phone'] : undefined;

  return {
    fullName,
    line1,
    ...(line2 !== undefined ? { line2 } : {}),
    city,
    ...(state !== undefined ? { state } : {}),
    postalCode,
    country,
    ...(phone !== undefined ? { phone } : {}),
  };
}

function toOrderItemRecord(
  item: PrismaOrderWithRelations['items'][number],
): OrderItemRecord {
  return {
    id: item.id,
    orderId: item.orderId,
    productId: item.productId,
    sku: item.sku,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
    lineTotalCents: item.lineTotalCents,
  };
}

function toStatusHistoryRecord(
  entry: PrismaOrderWithRelations['statusHistory'][number],
): OrderStatusHistoryRecord {
  return {
    id: entry.id,
    orderId: entry.orderId,
    fromStatus: entry.fromStatus as OrderStatusType | null,
    toStatus: entry.toStatus as OrderStatusType,
    reason: entry.reason,
    changedBy: entry.changedBy,
    createdAt: entry.createdAt,
  };
}

function toOrderRecord(order: PrismaOrderWithRelations): OrderRecord {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    userId: order.userId,
    status: order.status as OrderStatusType,
    totalAmountCents: order.totalAmountCents,
    currency: order.currency,
    shippingAddress: toShippingAddressSnapshot(order.shippingAddress),
    idempotencyKey: order.idempotencyKey,
    failureReason: order.failureReason,
    carrier: order.carrier,
    trackingNumber: order.trackingNumber,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items: order.items.map(toOrderItemRecord),
    statusHistory: order.statusHistory.map(toStatusHistoryRecord),
  };
}

@Injectable()
export class PrismaOrderRepository implements OrderRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findById(orderId: string): Promise<OrderRecord | null> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_INCLUDE,
    });
    return order ? toOrderRecord(order) : null;
  }

  async findByIdempotencyKey(key: string): Promise<OrderRecord | null> {
    const order = await this.prisma.order.findUnique({
      where: { idempotencyKey: key },
      include: ORDER_INCLUDE,
    });
    return order ? toOrderRecord(order) : null;
  }

  async listOrders(
    params: ListOrdersParams,
  ): Promise<PaginatedResponse<OrderRecord>> {
    const where: Prisma.OrderWhereInput = {
      ...(params.userId !== undefined ? { userId: params.userId } : {}),
      ...(params.status !== undefined
        ? { status: params.status as OrderStatus }
        : {}),
    };

    const skip = (params.page - 1) * params.limit;

    const [orders, totalItems] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip,
        take: params.limit,
      }),
      this.prisma.order.count({ where }),
    ]);

    const totalPages =
      totalItems === 0 ? 0 : Math.ceil(totalItems / params.limit);

    return {
      items: orders.map(toOrderRecord),
      meta: {
        page: params.page,
        limit: params.limit,
        totalItems,
        totalPages,
        hasNextPage: params.page < totalPages,
        hasPreviousPage: params.page > 1,
      },
    };
  }

  async createOrderWithOutbox(
    input: CreateOrderWithOutboxInput,
  ): Promise<OrderRecord> {
    const created = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          ...(input.id !== undefined ? { id: input.id } : {}),
          orderNumber: input.orderNumber,
          userId: input.userId,
          status: 'PENDING',
          totalAmountCents: input.totalAmountCents,
          currency: input.currency,
          shippingAddress:
            input.shippingAddress as unknown as Prisma.InputJsonValue,
          ...(input.idempotencyKey !== undefined
            ? { idempotencyKey: input.idempotencyKey }
            : {}),
          items: {
            create: input.items.map((item) => ({
              productId: item.productId,
              sku: item.sku,
              name: item.name,
              unitPriceCents: item.unitPriceCents,
              quantity: item.quantity,
              lineTotalCents: item.lineTotalCents,
            })),
          },
          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: 'PENDING',
              reason: input.reason ?? 'Order created',
              changedBy: input.changedBy,
            },
          },
        },
        include: ORDER_INCLUDE,
      });

      const outboxPayload: Record<string, unknown> =
        input.outboxEvent.payload['orderId'] === undefined
          ? { ...input.outboxEvent.payload, orderId: order.id }
          : input.outboxEvent.payload;

      await tx.outboxEvent.create({
        data: {
          aggregateType: input.outboxEvent.aggregateType,
          aggregateId: input.outboxEvent.aggregateId ?? order.id,
          eventType: input.outboxEvent.eventType,
          correlationId: input.outboxEvent.correlationId,
          payload: outboxPayload as unknown as Prisma.InputJsonValue,
        },
      });

      return order;
    });

    return toOrderRecord(created);
  }

  async transitionStatusWithOutbox(
    input: TransitionOrderWithOutboxInput,
  ): Promise<OrderRecord | null> {
    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const result = await tx.order.updateMany({
        where: {
          id: input.orderId,
          status: input.fromStatus as OrderStatus,
        },
        data: {
          status: input.toStatus as OrderStatus,
          ...(input.failureReason !== undefined
            ? { failureReason: input.failureReason }
            : {}),
          ...(input.carrier !== undefined ? { carrier: input.carrier } : {}),
          ...(input.trackingNumber !== undefined
            ? { trackingNumber: input.trackingNumber }
            : {}),
        },
      });

      if (result.count === 0) {
        return null;
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId: input.orderId,
          fromStatus: input.fromStatus as OrderStatus,
          toStatus: input.toStatus as OrderStatus,
          reason: input.reason ?? null,
          changedBy: input.changedBy,
        },
      });

      if (input.outboxEvent) {
        await tx.outboxEvent.create({
          data: {
            aggregateType: input.outboxEvent.aggregateType,
            aggregateId: input.outboxEvent.aggregateId ?? input.orderId,
            eventType: input.outboxEvent.eventType,
            correlationId: input.outboxEvent.correlationId,
            payload: input.outboxEvent
              .payload as unknown as Prisma.InputJsonValue,
          },
        });
      }

      return tx.order.findUnique({
        where: { id: input.orderId },
        include: ORDER_INCLUDE,
      });
    });

    return updatedOrder ? toOrderRecord(updatedOrder) : null;
  }
}
