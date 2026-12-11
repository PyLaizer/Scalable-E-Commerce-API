import type { AuthenticatedUser } from '@ecommerce/contracts';

export const ORDER_SERVICE_PORT = Symbol('ORDER_SERVICE_PORT');

export interface OrderSummary {
  id: string;
  userId: string;
  status: string;
  totalAmountCents: number;
  currency: string;
}

export interface OrderServicePort {
  getOrderById(
    orderId: string,
    user: AuthenticatedUser,
    correlationId?: string,
  ): Promise<OrderSummary | null>;
}
