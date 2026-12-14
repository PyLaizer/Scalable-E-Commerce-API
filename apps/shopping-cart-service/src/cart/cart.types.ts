export interface StoredCartItem {
  productId: string;
  sku: string;
  name: string;
  unitPriceCents: number;
  currency: string;
  imageUrl?: string;
  quantity: number;
  addedAt: string;
}

export interface StoredCart {
  userId: string;
  items: StoredCartItem[];
  updatedAt: string;
}

export interface CartViewItem extends StoredCartItem {
  lineTotalCents: number;
  availableQuantity?: number;
}

export interface CartView {
  userId: string;
  items: CartViewItem[];
  subtotalCents: number;
  totalItems: number;
  currency: string;
  stale: boolean;
  updatedAt: string;
}
