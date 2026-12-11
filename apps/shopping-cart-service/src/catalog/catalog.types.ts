export interface CatalogProductSnapshot {
  id: string;
  sku: string;
  name: string;
  priceCents: number;
  currency: string;
  availableQuantity: number;
  isActive: boolean;
  imageUrl?: string;
}
