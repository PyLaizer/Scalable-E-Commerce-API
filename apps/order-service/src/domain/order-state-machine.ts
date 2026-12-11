import { BadRequestException } from '@nestjs/common';

export const ORDER_STATUSES = {
  PENDING: 'PENDING',
  STOCK_RESERVED: 'STOCK_RESERVED',
  PAID: 'PAID',
  SHIPPED: 'SHIPPED',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
} as const;

export type OrderStatusType =
  (typeof ORDER_STATUSES)[keyof typeof ORDER_STATUSES];

const ALLOWED_TRANSITIONS: Readonly<
  Record<OrderStatusType, readonly OrderStatusType[]>
> = {
  [ORDER_STATUSES.PENDING]: [
    ORDER_STATUSES.STOCK_RESERVED,
    ORDER_STATUSES.CANCELLED,
    ORDER_STATUSES.FAILED,
  ],
  [ORDER_STATUSES.STOCK_RESERVED]: [
    ORDER_STATUSES.PAID,
    ORDER_STATUSES.CANCELLED,
    ORDER_STATUSES.FAILED,
  ],
  [ORDER_STATUSES.PAID]: [ORDER_STATUSES.SHIPPED, ORDER_STATUSES.CANCELLED],
  [ORDER_STATUSES.SHIPPED]: [ORDER_STATUSES.DELIVERED],
  [ORDER_STATUSES.DELIVERED]: [],
  [ORDER_STATUSES.CANCELLED]: [],
  [ORDER_STATUSES.FAILED]: [],
};

export function canTransitionOrderStatus(
  from: OrderStatusType,
  to: OrderStatusType,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidOrderTransition(
  from: OrderStatusType,
  to: OrderStatusType,
): void {
  if (!canTransitionOrderStatus(from, to)) {
    throw new BadRequestException(
      `Invalid order status transition from ${from} to ${to}`,
    );
  }
}

export function isCancellableByCustomer(status: OrderStatusType): boolean {
  return (
    status === ORDER_STATUSES.PENDING ||
    status === ORDER_STATUSES.STOCK_RESERVED
  );
}
