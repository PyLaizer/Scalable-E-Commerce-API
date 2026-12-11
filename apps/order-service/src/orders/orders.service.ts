import { randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ROUTING_KEYS,
  USER_ROLES,
  type AuthenticatedUser,
  type OrderCreatedPayload,
  type OrderShippedPayload,
  type PaginatedResponse,
} from '@ecommerce/contracts';
import { Money } from '../domain/money.value-object';
import {
  ORDER_STATUSES,
  assertValidOrderTransition,
  canTransitionOrderStatus,
  isCancellableByCustomer,
} from '../domain/order-state-machine';
import {
  CART_SERVICE_PORT,
  type CartServicePort,
} from '../ports/cart-service.port';
import {
  ORDER_REPOSITORY_PORT,
  type CreateOrderItemInput,
  type OrderRecord,
  type OrderRepositoryPort,
  type OutboxEventInput,
  type ShippingAddressSnapshot,
} from '../ports/order-repository.port';
import type { CancelOrderDto } from './dto/cancel-order.dto';
import type { CreateOrderDto } from './dto/create-order.dto';
import type { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import type { UpdateOrderStatusDto } from './dto/update-order-status.dto';

function generateOrderNumber(now: Date = new Date()): string {
  const year = now.getUTCFullYear().toString();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const suffix = randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${year}${month}${day}-${suffix}`;
}

function formatShippingAddress(address: ShippingAddressSnapshot): string {
  const parts = [
    address.line1,
    address.line2,
    address.city,
    address.state ? `${address.state} ${address.postalCode}` : address.postalCode,
    address.country,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));

  return parts.join(', ');
}

@Injectable()
export class OrdersService {
  constructor(
    @Inject(ORDER_REPOSITORY_PORT)
    private readonly orderRepo: OrderRepositoryPort,
    @Inject(CART_SERVICE_PORT)
    private readonly cartClient: CartServicePort,
  ) {}

  async createOrder(
    user: AuthenticatedUser,
    dto: CreateOrderDto,
    idempotencyKey?: string,
    correlationId?: string,
  ): Promise<OrderRecord> {
    if (idempotencyKey) {
      const existing = await this.orderRepo.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        if (existing.userId === user.userId) {
          return existing;
        }
        throw new ConflictException(
          'Idempotency key has already been used by another user',
        );
      }
    }

    const cart = await this.cartClient.getUserCart(user, correlationId);

    if (cart.items.length === 0) {
      throw new BadRequestException('Shopping cart is empty');
    }

    if (cart.stale) {
      throw new ServiceUnavailableException(
        'Unable to verify live product prices; please try again shortly',
      );
    }

    const currency = cart.currency || 'USD';
    const lineTotals: Money[] = [];
    const items: CreateOrderItemInput[] = cart.items.map((item) => {
      const lineTotal = Money.of(item.unitPriceCents, currency).multiply(
        item.quantity,
      );
      lineTotals.push(lineTotal);

      return {
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        unitPriceCents: item.unitPriceCents,
        quantity: item.quantity,
        lineTotalCents: lineTotal.amountCents,
      };
    });

    const totalMoney = Money.sum(lineTotals, currency);
    const orderId = randomUUID();
    const orderNumber = generateOrderNumber();

    const orderCreatedPayload: OrderCreatedPayload = {
      orderId,
      userId: user.userId,
      items: items.map((item) => ({
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        unitPriceCents: item.unitPriceCents,
        quantity: item.quantity,
      })),
      totalAmountCents: totalMoney.amountCents,
      currency: totalMoney.currency,
      shippingAddress: formatShippingAddress(dto.shippingAddress),
    };

    return this.orderRepo.createOrderWithOutbox({
      id: orderId,
      orderNumber,
      userId: user.userId,
      totalAmountCents: totalMoney.amountCents,
      currency: totalMoney.currency,
      shippingAddress: dto.shippingAddress,
      idempotencyKey,
      changedBy: user.userId,
      reason: 'Order created',
      items,
      outboxEvent: {
        aggregateType: 'Order',
        aggregateId: orderId,
        eventType: ROUTING_KEYS.ORDER_CREATED,
        correlationId: correlationId ?? randomUUID(),
        payload: { ...orderCreatedPayload },
      },
    });
  }

  async listOrders(
    user: AuthenticatedUser,
    query: ListOrdersQueryDto,
  ): Promise<PaginatedResponse<OrderRecord>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    return this.orderRepo.listOrders({
      userId: user.role === USER_ROLES.ADMIN ? undefined : user.userId,
      status: query.status,
      page,
      limit,
    });
  }

  async getOrderById(
    user: AuthenticatedUser,
    orderId: string,
  ): Promise<OrderRecord> {
    const order = await this.orderRepo.findById(orderId);
    if (!order || (user.role !== USER_ROLES.ADMIN && order.userId !== user.userId)) {
      throw new NotFoundException(`Order "${orderId}" not found`);
    }

    return order;
  }

  async cancelOrder(
    user: AuthenticatedUser,
    orderId: string,
    dto: CancelOrderDto,
    correlationId?: string,
  ): Promise<OrderRecord> {
    const order = await this.getOrderById(user, orderId);

    const canCancel =
      user.role === USER_ROLES.ADMIN
        ? canTransitionOrderStatus(order.status, ORDER_STATUSES.CANCELLED)
        : isCancellableByCustomer(order.status);

    if (!canCancel) {
      throw new BadRequestException(
        `Order cannot be cancelled while in status ${order.status}`,
      );
    }

    const reason = dto.reason?.trim() || 'Cancelled by customer';

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId: order.id,
      fromStatus: order.status,
      toStatus: ORDER_STATUSES.CANCELLED,
      changedBy: user.userId,
      reason,
      outboxEvent: {
        aggregateType: 'Order',
        aggregateId: order.id,
        eventType: ROUTING_KEYS.ORDER_CANCELLED,
        correlationId: correlationId ?? randomUUID(),
        payload: {
          orderId: order.id,
          userId: order.userId,
          reason,
        },
      },
    });

    if (!updated) {
      throw new ConflictException(
        `Order "${orderId}" status changed concurrently; please retry`,
      );
    }

    return updated;
  }

  async updateOrderStatus(
    admin: AuthenticatedUser,
    orderId: string,
    dto: UpdateOrderStatusDto,
    correlationId?: string,
  ): Promise<OrderRecord> {
    const order = await this.orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundException(`Order "${orderId}" not found`);
    }

    assertValidOrderTransition(order.status, dto.status);

    let outboxEvent: OutboxEventInput | undefined;
    let carrier: string | undefined;
    let trackingNumber: string | undefined;

    if (dto.status === ORDER_STATUSES.SHIPPED) {
      carrier = dto.carrier?.trim();
      trackingNumber = dto.trackingNumber?.trim();

      if (!carrier || !trackingNumber) {
        throw new BadRequestException(
          'Carrier and trackingNumber are required when transitioning an order to SHIPPED',
        );
      }

      const shippedPayload: OrderShippedPayload = {
        orderId: order.id,
        userId: order.userId,
        carrier,
        trackingNumber,
        shippedAt: new Date().toISOString(),
      };

      outboxEvent = {
        aggregateType: 'Order',
        aggregateId: order.id,
        eventType: ROUTING_KEYS.ORDER_SHIPPED,
        correlationId: correlationId ?? randomUUID(),
        payload: { ...shippedPayload },
      };
    } else if (dto.status === ORDER_STATUSES.CANCELLED) {
      const reason = dto.reason?.trim() || 'Cancelled by administrator';
      outboxEvent = {
        aggregateType: 'Order',
        aggregateId: order.id,
        eventType: ROUTING_KEYS.ORDER_CANCELLED,
        correlationId: correlationId ?? randomUUID(),
        payload: {
          orderId: order.id,
          userId: order.userId,
          reason,
        },
      };
    }

    const updated = await this.orderRepo.transitionStatusWithOutbox({
      orderId: order.id,
      fromStatus: order.status,
      toStatus: dto.status,
      changedBy: admin.userId,
      reason: dto.reason?.trim(),
      carrier,
      trackingNumber,
      outboxEvent,
    });

    if (!updated) {
      throw new ConflictException(
        `Order "${orderId}" status changed concurrently; please retry`,
      );
    }

    return updated;
  }
}
