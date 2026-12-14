import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import Redis from 'ioredis';
import type { StoredCart } from '../cart/cart.types';
import { CART_CONFIG, type CartConfig } from '../config/cart.config';

export function cartRedisKey(userId: string): string {
  return `cart:${userId}`;
}

@Injectable()
export class CartRedisService implements OnApplicationShutdown {
  private readonly logger = new Logger(CartRedisService.name);
  private readonly client: Redis;

  constructor(
    @Inject(CART_CONFIG)
    private readonly config: CartConfig,
  ) {
    this.client = new Redis(config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
    });

    this.client.on('error', (err: Error) => {
      this.logger.warn(`Redis cart store error: ${err.message}`);
    });
  }

  async getCart(userId: string): Promise<StoredCart | null> {
    await this.ensureConnected();
    const raw = await this.client.get(cartRedisKey(userId));
    if (raw === null) {
      return null;
    }

    try {
      return JSON.parse(raw) as StoredCart;
    } catch (err) {
      this.logger.warn(
        `Corrupted cart payload in Redis for user "${userId}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async saveCart(userId: string, cart: StoredCart): Promise<void> {
    await this.ensureConnected();
    await this.client.set(
      cartRedisKey(userId),
      JSON.stringify(cart),
      'EX',
      this.config.cartTtlSeconds,
    );
  }

  async clearCart(userId: string): Promise<void> {
    await this.ensureConnected();
    await this.client.del(cartRedisKey(userId));
  }

  async checkHealth(): Promise<boolean> {
    try {
      await this.ensureConnected();
      const pong = await this.client.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      if (this.client.status !== 'end') {
        await this.client.quit();
      }
    } catch {
      this.client.disconnect();
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
  }
}
