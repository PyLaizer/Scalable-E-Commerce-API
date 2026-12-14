import type { AuthenticatedUser } from '@ecommerce/contracts';

export const CART_SERVICE_PORT = Symbol('CART_SERVICE_PORT');

export interface CartSnapshotItem {
  productId: string;
  sku: string;
  name: string;
  unitPriceCents: number;
  currency: string;
  quantity: number;
  lineTotalCents: number;
}

export interface CartSnapshot {
  userId: string;
  items: CartSnapshotItem[];
  subtotalCents: number;
  totalItems: number;
  currency: string;
  stale: boolean;
}

export interface CartServicePort {
  getUserCart(
    user: AuthenticatedUser,
    correlationId?: string,
  ): Promise<CartSnapshot>;
}
