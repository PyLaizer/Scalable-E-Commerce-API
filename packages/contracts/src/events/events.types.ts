import type { RoutingKey } from './rabbitmq.constants';

export interface EventEnvelope<T> {
  eventId: string;
  eventType: RoutingKey;
  occurredAt: string;
  correlationId: string;
  version: number;
  payload: T;
}

export interface OrderItemSnapshot {
  productId: string;
  sku: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
}

export interface UserRegisteredPayload {
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  registeredAt: string;
}

export interface UserEmailVerificationRequestedPayload {
  userId: string;
  email: string;
  firstName: string;
  verificationUrl: string;
  expiresAt: string;
}

export interface OrderCreatedPayload {
  orderId: string;
  userId: string;
  items: OrderItemSnapshot[];
  totalAmountCents: number;
  currency: string;
  shippingAddress: string;
}

export interface StockReservedPayload {
  orderId: string;
  reservationId: string;
  items: Array<{
    productId: string;
    sku: string;
    quantity: number;
  }>;
  reservedAt: string;
}

export interface StockReservationFailedPayload {
  orderId: string;
  reason: string;
  failedItems: Array<{
    productId: string;
    sku: string;
    requestedQuantity: number;
    availableQuantity: number;
  }>;
}

export interface StockReleasedPayload {
  orderId: string;
  reservationId?: string;
  reason: string;
  releasedAt: string;
}

export interface PaymentSucceededPayload {
  paymentId: string;
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
  providerReference: string;
  paidAt: string;
}

export interface PaymentFailedPayload {
  paymentId: string;
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
  reason: string;
  failedAt: string;
}

export interface OrderShippedPayload {
  orderId: string;
  userId: string;
  carrier: string;
  trackingNumber: string;
  shippedAt: string;
}
