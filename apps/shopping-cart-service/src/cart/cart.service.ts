import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CatalogClient } from '../catalog/catalog.client';
import { CartRedisService } from '../redis/cart-redis.service';
import type {
  CartView,
  CartViewItem,
  StoredCart,
  StoredCartItem,
} from './cart.types';
import type { AddCartItemDto } from './dto/add-cart-item.dto';
import type { UpdateCartItemDto } from './dto/update-cart-item.dto';

const MAX_ITEM_QUANTITY = 99;
const DEFAULT_CURRENCY = 'USD';

@Injectable()
export class CartService {
  private readonly logger = new Logger(CartService.name);

  constructor(
    private readonly cartRedisService: CartRedisService,
    private readonly catalogClient: CatalogClient,
  ) {}

  async getCart(userId: string, correlationId?: string): Promise<CartView> {
    const stored = await this.cartRedisService.getCart(userId);
    if (!stored || stored.items.length === 0) {
      return this.buildEmptyCartView(userId, stored?.updatedAt);
    }

    const productIds = stored.items.map((item) => item.productId);

    try {
      const snapshotById = await this.catalogClient.getProductsBatch(
        productIds,
        correlationId,
      );
      const availabilityByProductId = new Map<string, number>();

      let hasChanges = false;
      const refreshedItems: StoredCartItem[] = stored.items.map((item) => {
        const snapshot = snapshotById.get(item.productId);
        if (!snapshot) {
          return item;
        }

        availabilityByProductId.set(item.productId, snapshot.availableQuantity);

        const nextImageUrl = snapshot.imageUrl;
        const itemChanged =
          item.unitPriceCents !== snapshot.priceCents ||
          item.name !== snapshot.name ||
          item.sku !== snapshot.sku ||
          item.currency !== snapshot.currency ||
          item.imageUrl !== nextImageUrl;

        if (!itemChanged) {
          return item;
        }

        hasChanges = true;
        return {
          productId: item.productId,
          sku: snapshot.sku,
          name: snapshot.name,
          unitPriceCents: snapshot.priceCents,
          currency: snapshot.currency,
          ...(nextImageUrl !== undefined ? { imageUrl: nextImageUrl } : {}),
          quantity: item.quantity,
          addedAt: item.addedAt,
        };
      });

      if (hasChanges) {
        const updatedCart: StoredCart = {
          userId,
          items: refreshedItems,
          updatedAt: new Date().toISOString(),
        };
        await this.cartRedisService.saveCart(userId, updatedCart);
        return this.buildCartView(updatedCart, false, availabilityByProductId);
      }

      return this.buildCartView(stored, false, availabilityByProductId);
    } catch (err) {
      this.logger.warn(
        `Catalog lookup failed while loading cart for user "${userId}"; returning cached snapshot: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return this.buildCartView(stored, true);
    }
  }

  async addItem(
    userId: string,
    dto: AddCartItemDto,
    correlationId?: string,
  ): Promise<CartView> {
    const existingCart = await this.cartRedisService.getCart(userId);
    const items = existingCart ? [...existingCart.items] : [];
    const existingIndex = items.findIndex(
      (item) => item.productId === dto.productId,
    );
    const existingItem = existingIndex >= 0 ? items[existingIndex] : undefined;
    const nextQuantity = (existingItem?.quantity ?? 0) + dto.quantity;

    if (nextQuantity > MAX_ITEM_QUANTITY) {
      throw new BadRequestException(
        `Cart item quantity cannot exceed ${MAX_ITEM_QUANTITY}`,
      );
    }

    const product = await this.catalogClient.getProductById(
      dto.productId,
      correlationId,
    );
    if (!product || !product.isActive) {
      throw new NotFoundException(
        `Product "${dto.productId}" was not found or is inactive`,
      );
    }

    if (product.availableQuantity < nextQuantity) {
      throw new BadRequestException(
        `Insufficient stock for product "${product.name}". Available: ${product.availableQuantity}, requested: ${nextQuantity}`,
      );
    }

    const now = new Date().toISOString();
    const updatedItem: StoredCartItem = {
      productId: product.id,
      sku: product.sku,
      name: product.name,
      unitPriceCents: product.priceCents,
      currency: product.currency,
      ...(product.imageUrl !== undefined ? { imageUrl: product.imageUrl } : {}),
      quantity: nextQuantity,
      addedAt: existingItem?.addedAt ?? now,
    };

    if (existingIndex >= 0) {
      items[existingIndex] = updatedItem;
    } else {
      items.push(updatedItem);
    }

    const updatedCart: StoredCart = {
      userId,
      items,
      updatedAt: now,
    };
    await this.cartRedisService.saveCart(userId, updatedCart);

    return this.buildCartView(
      updatedCart,
      false,
      new Map([[product.id, product.availableQuantity]]),
    );
  }

  async updateItemQuantity(
    userId: string,
    productId: string,
    dto: UpdateCartItemDto,
    correlationId?: string,
  ): Promise<CartView> {
    const existingCart = await this.cartRedisService.getCart(userId);
    const existingIndex =
      existingCart?.items.findIndex((item) => item.productId === productId) ??
      -1;

    if (!existingCart || existingIndex === -1) {
      throw new NotFoundException(`Product "${productId}" is not in the cart`);
    }

    if (dto.quantity === 0) {
      return this.removeItemFromCart(userId, existingCart, productId);
    }

    const product = await this.catalogClient.getProductById(
      productId,
      correlationId,
    );
    if (!product || !product.isActive) {
      throw new NotFoundException(
        `Product "${productId}" was not found or is inactive`,
      );
    }

    if (product.availableQuantity < dto.quantity) {
      throw new BadRequestException(
        `Insufficient stock for product "${product.name}". Available: ${product.availableQuantity}, requested: ${dto.quantity}`,
      );
    }

    const now = new Date().toISOString();
    const existingItem = existingCart.items[existingIndex]!;
    const items = [...existingCart.items];
    items[existingIndex] = {
      productId: product.id,
      sku: product.sku,
      name: product.name,
      unitPriceCents: product.priceCents,
      currency: product.currency,
      ...(product.imageUrl !== undefined ? { imageUrl: product.imageUrl } : {}),
      quantity: dto.quantity,
      addedAt: existingItem.addedAt,
    };

    const updatedCart: StoredCart = {
      userId,
      items,
      updatedAt: now,
    };
    await this.cartRedisService.saveCart(userId, updatedCart);

    return this.buildCartView(
      updatedCart,
      false,
      new Map([[product.id, product.availableQuantity]]),
    );
  }

  async removeItem(userId: string, productId: string): Promise<CartView> {
    const existingCart = await this.cartRedisService.getCart(userId);
    if (
      !existingCart ||
      !existingCart.items.some((item) => item.productId === productId)
    ) {
      throw new NotFoundException(`Product "${productId}" is not in the cart`);
    }

    return this.removeItemFromCart(userId, existingCart, productId);
  }

  async clearCart(userId: string): Promise<{ message: string }> {
    await this.cartRedisService.clearCart(userId);
    return { message: 'Cart cleared' };
  }

  private async removeItemFromCart(
    userId: string,
    existingCart: StoredCart,
    productId: string,
  ): Promise<CartView> {
    const remainingItems = existingCart.items.filter(
      (item) => item.productId !== productId,
    );
    const now = new Date().toISOString();

    if (remainingItems.length === 0) {
      await this.cartRedisService.clearCart(userId);
      return this.buildEmptyCartView(userId, now);
    }

    const updatedCart: StoredCart = {
      userId,
      items: remainingItems,
      updatedAt: now,
    };
    await this.cartRedisService.saveCart(userId, updatedCart);
    return this.buildCartView(updatedCart, false);
  }

  private buildEmptyCartView(userId: string, updatedAt?: string): CartView {
    return {
      userId,
      items: [],
      subtotalCents: 0,
      totalItems: 0,
      currency: DEFAULT_CURRENCY,
      stale: false,
      updatedAt: updatedAt ?? new Date().toISOString(),
    };
  }

  private buildCartView(
    cart: StoredCart,
    stale: boolean,
    availabilityByProductId?: Map<string, number>,
  ): CartView {
    const items: CartViewItem[] = cart.items.map((item) => {
      const availableQuantity = availabilityByProductId?.get(item.productId);
      return {
        ...item,
        lineTotalCents: item.unitPriceCents * item.quantity,
        ...(availableQuantity !== undefined ? { availableQuantity } : {}),
      };
    });

    const subtotalCents = items.reduce(
      (sum, item) => sum + item.lineTotalCents,
      0,
    );
    const totalItems = items.reduce((sum, item) => sum + item.quantity, 0);
    const currency = items[0]?.currency ?? DEFAULT_CURRENCY;

    return {
      userId: cart.userId,
      items,
      subtotalCents,
      totalItems,
      currency,
      stale,
      updatedAt: cart.updatedAt,
    };
  }
}
