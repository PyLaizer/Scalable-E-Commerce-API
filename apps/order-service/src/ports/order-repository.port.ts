import type { PaginatedResponse, RoutingKey } from '@ecommerce/contracts';
import type { OrderStatusType } from '../domain/order-state-machine';

export const ORDER_REPOSITORY_PORT = Symbol('ORDER_REPOSITORY_PORT');

export interface ShippingAddressSnapshot {
  fullName: string;
  line1: string;
  line2?: string;
  city: string;
  state?: string;
  postalCode: string;
  country: string;
  phone?: string;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  productId: string;
  sku: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface OrderStatusHistoryRecord {
  id: string;
  orderId: string;
  fromStatus: OrderStatusType | null;
  toStatus: OrderStatusType;
  reason: string | null;
  changedBy: string;
  createdAt: Date;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  userId: string;
  status: OrderStatusType;
  totalAmountCents: number;
  currency: string;
  shippingAddress: ShippingAddressSnapshot;
  idempotencyKey: string | null;
  failureReason: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  createdAt: Date;
  updatedAt: Date;
  items: OrderItemRecord[];
  statusHistory: OrderStatusHistoryRecord[];
}

export interface OutboxEventInput {
  aggregateType: string;
  aggregateId?: string;
  eventType: RoutingKey;
  correlationId: string;
  payload: Record<string, unknown>;
}

export interface CreateOrderItemInput {
  productId: string;
  sku: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface CreateOrderWithOutboxInput {
  id?: string;
  orderNumber: string;
  userId: string;
  totalAmountCents: number;
  currency: string;
  shippingAddress: ShippingAddressSnapshot;
  idempotencyKey?: string;
  changedBy: string;
  reason?: string;
  items: CreateOrderItemInput[];
  outboxEvent: OutboxEventInput;
}

export interface TransitionOrderWithOutboxInput {
  orderId: string;
  fromStatus: OrderStatusType;
  toStatus: OrderStatusType;
  changedBy: string;
  reason?: string;
  failureReason?: string;
  carrier?: string;
  trackingNumber?: string;
  outboxEvent?: OutboxEventInput;
}

export interface ListOrdersParams {
  userId?: string;
  status?: OrderStatusType;
  page: number;
  limit: number;
}

export interface OrderRepositoryPort {
  findById(orderId: string): Promise<OrderRecord | null>;
  findByIdempotencyKey(key: string): Promise<OrderRecord | null>;
  listOrders(params: ListOrdersParams): Promise<PaginatedResponse<OrderRecord>>;
  createOrderWithOutbox(
    input: CreateOrderWithOutboxInput,
  ): Promise<OrderRecord>;
  transitionStatusWithOutbox(
    input: TransitionOrderWithOutboxInput,
  ): Promise<OrderRecord | null>;
}
