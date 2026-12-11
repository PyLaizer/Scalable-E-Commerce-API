import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { CatalogClient } from '../catalog/catalog.client';
import type { CatalogProductSnapshot } from '../catalog/catalog.types';
import type { CartRedisService } from '../redis/cart-redis.service';
import { CartService } from './cart.service';
import type { StoredCart } from './cart.types';

describe('CartService', () => {
  let cartService: CartService;
  let cartRedisService: jest.Mocked<
    Pick<CartRedisService, 'getCart' | 'saveCart' | 'clearCart'>
  >;
  let catalogClient: jest.Mocked<
    Pick<CatalogClient, 'getProductsBatch' | 'getProductById'>
  >;

  const userId = 'user-123';
  const correlationId = 'corr-abc';

  const makeProduct = (
    overrides: Partial<CatalogProductSnapshot> = {},
  ): CatalogProductSnapshot => ({
    id: 'prod-1',
    sku: 'SKU-001',
    name: 'Wireless Keyboard',
    priceCents: 4999,
    currency: 'USD',
    imageUrl: 'https://cdn.example.com/keyboard.jpg',
    availableQuantity: 10,
    isActive: true,
    ...overrides,
  });

  const makeStoredCart = (overrides: Partial<StoredCart> = {}): StoredCart => ({
    userId,
    items: [
      {
        productId: 'prod-1',
        sku: 'SKU-001',
        name: 'Wireless Keyboard',
        unitPriceCents: 4999,
        currency: 'USD',
        imageUrl: 'https://cdn.example.com/keyboard.jpg',
        quantity: 2,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  beforeEach(() => {
    cartRedisService = {
      getCart: jest.fn(),
      saveCart: jest.fn().mockResolvedValue(undefined),
      clearCart: jest.fn().mockResolvedValue(undefined),
    };

    catalogClient = {
      getProductsBatch: jest.fn(),
      getProductById: jest.fn(),
    };

    cartService = new CartService(
      cartRedisService as unknown as CartRedisService,
      catalogClient as unknown as CatalogClient,
    );
  });

  describe('getCart', () => {
    it('returns an empty cart view when no cart exists in Redis', async () => {
      cartRedisService.getCart.mockResolvedValue(null);

      const result = await cartService.getCart(userId, correlationId);

      expect(result.userId).toBe(userId);
      expect(result.items).toEqual([]);
      expect(result.subtotalCents).toBe(0);
      expect(result.totalItems).toBe(0);
      expect(result.currency).toBe('USD');
      expect(result.stale).toBe(false);
      expect(catalogClient.getProductsBatch).not.toHaveBeenCalled();
    });

    it('refreshes item prices/names from Catalog, persists updates, and computes totals', async () => {
      const storedCart = makeStoredCart({
        items: [
          {
            productId: 'prod-1',
            sku: 'SKU-001',
            name: 'Old Name',
            unitPriceCents: 4500,
            currency: 'USD',
            quantity: 2,
            addedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            productId: 'prod-2',
            sku: 'SKU-002',
            name: 'Mouse',
            unitPriceCents: 2500,
            currency: 'USD',
            quantity: 1,
            addedAt: '2026-01-01T00:05:00.000Z',
          },
        ],
      });
      cartRedisService.getCart.mockResolvedValue(storedCart);

      const liveProd1 = makeProduct({
        id: 'prod-1',
        name: 'Wireless Keyboard v2',
        priceCents: 5000,
        availableQuantity: 7,
      });
      const liveProd2 = makeProduct({
        id: 'prod-2',
        sku: 'SKU-002',
        name: 'Mouse',
        priceCents: 2500,
        imageUrl: undefined,
        availableQuantity: 4,
      });
      catalogClient.getProductsBatch.mockResolvedValue(
        new Map([
          ['prod-1', liveProd1],
          ['prod-2', liveProd2],
        ]),
      );

      const result = await cartService.getCart(userId, correlationId);

      expect(catalogClient.getProductsBatch).toHaveBeenCalledWith(
        ['prod-1', 'prod-2'],
        correlationId,
      );
      expect(cartRedisService.saveCart).toHaveBeenCalledTimes(1);
      expect(result.stale).toBe(false);
      expect(result.totalItems).toBe(3);
      expect(result.subtotalCents).toBe(12500);
      expect(result.items[0]).toMatchObject({
        productId: 'prod-1',
        name: 'Wireless Keyboard v2',
        unitPriceCents: 5000,
        lineTotalCents: 10000,
        availableQuantity: 7,
      });
      expect(result.items[1]).toMatchObject({
        productId: 'prod-2',
        lineTotalCents: 2500,
        availableQuantity: 4,
      });
    });

    it('falls back to cached cart with stale: true when Catalog service fails', async () => {
      const storedCart = makeStoredCart();
      cartRedisService.getCart.mockResolvedValue(storedCart);
      catalogClient.getProductsBatch.mockRejectedValue(
        new ServiceUnavailableException('Circuit breaker open'),
      );

      const result = await cartService.getCart(userId, correlationId);

      expect(result.stale).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.subtotalCents).toBe(9998);
      expect(result.totalItems).toBe(2);
      expect(cartRedisService.saveCart).not.toHaveBeenCalled();
    });
  });

  describe('addItem', () => {
    it('adds a new item to an empty cart using authoritative Catalog data', async () => {
      cartRedisService.getCart.mockResolvedValue(null);
      catalogClient.getProductById.mockResolvedValue(makeProduct());

      const result = await cartService.addItem(
        userId,
        { productId: 'prod-1', quantity: 2 },
        correlationId,
      );

      expect(catalogClient.getProductById).toHaveBeenCalledWith(
        'prod-1',
        correlationId,
      );
      expect(cartRedisService.saveCart).toHaveBeenCalledTimes(1);
      expect(result.stale).toBe(false);
      expect(result.totalItems).toBe(2);
      expect(result.subtotalCents).toBe(9998);
      expect(result.items[0]).toMatchObject({
        productId: 'prod-1',
        sku: 'SKU-001',
        unitPriceCents: 4999,
        quantity: 2,
        lineTotalCents: 9998,
        availableQuantity: 10,
      });
    });

    it('merges duplicate product quantities and preserves original addedAt', async () => {
      const storedCart = makeStoredCart();
      cartRedisService.getCart.mockResolvedValue(storedCart);
      catalogClient.getProductById.mockResolvedValue(
        makeProduct({ priceCents: 5200, availableQuantity: 10 }),
      );

      const result = await cartService.addItem(
        userId,
        { productId: 'prod-1', quantity: 3 },
        correlationId,
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        productId: 'prod-1',
        quantity: 5,
        unitPriceCents: 5200,
        lineTotalCents: 26000,
        addedAt: '2026-01-01T00:00:00.000Z',
      });
      expect(result.totalItems).toBe(5);
      expect(result.subtotalCents).toBe(26000);
    });

    it('throws NotFoundException when product is missing or inactive', async () => {
      cartRedisService.getCart.mockResolvedValue(null);
      catalogClient.getProductById.mockResolvedValueOnce(null);

      await expect(
        cartService.addItem(userId, { productId: 'missing', quantity: 1 }),
      ).rejects.toThrow(NotFoundException);

      catalogClient.getProductById.mockResolvedValueOnce(
        makeProduct({ isActive: false }),
      );

      await expect(
        cartService.addItem(userId, { productId: 'prod-1', quantity: 1 }),
      ).rejects.toThrow(NotFoundException);

      expect(cartRedisService.saveCart).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when available stock is insufficient', async () => {
      cartRedisService.getCart.mockResolvedValue(makeStoredCart());
      catalogClient.getProductById.mockResolvedValue(
        makeProduct({ availableQuantity: 3 }),
      );

      await expect(
        cartService.addItem(userId, { productId: 'prod-1', quantity: 2 }),
      ).rejects.toThrow(BadRequestException);

      expect(cartRedisService.saveCart).not.toHaveBeenCalled();
    });
  });

  describe('updateItemQuantity', () => {
    it('updates item quantity when stock is sufficient', async () => {
      cartRedisService.getCart.mockResolvedValue(makeStoredCart());
      catalogClient.getProductById.mockResolvedValue(
        makeProduct({ availableQuantity: 8 }),
      );

      const result = await cartService.updateItemQuantity(
        userId,
        'prod-1',
        { quantity: 5 },
        correlationId,
      );

      expect(cartRedisService.saveCart).toHaveBeenCalledTimes(1);
      expect(result.items[0]?.quantity).toBe(5);
      expect(result.totalItems).toBe(5);
      expect(result.subtotalCents).toBe(24995);
    });

    it('removes the item and clears Redis when quantity is 0 for the last item', async () => {
      cartRedisService.getCart.mockResolvedValue(makeStoredCart());

      const result = await cartService.updateItemQuantity(userId, 'prod-1', {
        quantity: 0,
      });

      expect(cartRedisService.clearCart).toHaveBeenCalledWith(userId);
      expect(catalogClient.getProductById).not.toHaveBeenCalled();
      expect(result.items).toEqual([]);
      expect(result.subtotalCents).toBe(0);
      expect(result.totalItems).toBe(0);
    });

    it('throws BadRequestException when requested quantity exceeds available stock', async () => {
      cartRedisService.getCart.mockResolvedValue(makeStoredCart());
      catalogClient.getProductById.mockResolvedValue(
        makeProduct({ availableQuantity: 2 }),
      );

      await expect(
        cartService.updateItemQuantity(userId, 'prod-1', { quantity: 4 }),
      ).rejects.toThrow(BadRequestException);

      expect(cartRedisService.saveCart).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when item is not in the cart', async () => {
      cartRedisService.getCart.mockResolvedValue(makeStoredCart());

      await expect(
        cartService.updateItemQuantity(userId, 'unknown-prod', { quantity: 2 }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('removeItem', () => {
    it('removes an item and saves remaining items back to Redis', async () => {
      const storedCart = makeStoredCart({
        items: [
          ...makeStoredCart().items,
          {
            productId: 'prod-2',
            sku: 'SKU-002',
            name: 'Mouse',
            unitPriceCents: 2500,
            currency: 'USD',
            quantity: 1,
            addedAt: '2026-01-01T00:05:00.000Z',
          },
        ],
      });
      cartRedisService.getCart.mockResolvedValue(storedCart);

      const result = await cartService.removeItem(userId, 'prod-1');

      expect(cartRedisService.saveCart).toHaveBeenCalledTimes(1);
      expect(cartRedisService.clearCart).not.toHaveBeenCalled();
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.productId).toBe('prod-2');
      expect(result.subtotalCents).toBe(2500);
    });

    it('throws NotFoundException when product is not in the cart', async () => {
      cartRedisService.getCart.mockResolvedValue(null);

      await expect(cartService.removeItem(userId, 'prod-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('clearCart', () => {
    it('clears the user cart in Redis', async () => {
      const result = await cartService.clearCart(userId);

      expect(cartRedisService.clearCart).toHaveBeenCalledWith(userId);
      expect(result).toEqual({ message: 'Cart cleared' });
    });
  });
});
