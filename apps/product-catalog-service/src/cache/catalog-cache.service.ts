import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import Redis from 'ioredis';
import {
  CATALOG_CONFIG,
  type CatalogConfig,
} from '../config/catalog.config';

export const CATALOG_CACHE_KEYS = {
  CATEGORIES_ACTIVE: 'catalog:categories:active',
  productById: (id: string): string => `catalog:product:id:${id}`,
  productBySlug: (slug: string): string => `catalog:product:slug:${slug}`,
} as const;

@Injectable()
export class CatalogCacheService implements OnApplicationShutdown {
  private readonly logger = new Logger(CatalogCacheService.name);
  private readonly client: Redis;

  constructor(
    @Inject(CATALOG_CONFIG)
    private readonly config: CatalogConfig,
  ) {
    this.client = new Redis(config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });

    this.client.on('error', (err: Error) => {
      this.logger.warn(`Redis cache connection error: ${err.message}`);
    });
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      await this.ensureConnected();
      const raw = await this.client.get(key);
      if (raw === null) {
        return null;
      }
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.debug(
        `Cache GET failed for key "${key}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    try {
      await this.ensureConnected();
      const ttl = ttlSeconds ?? this.config.cacheTtlSeconds;
      await this.client.set(key, JSON.stringify(value), 'EX', ttl);
    } catch (err) {
      this.logger.debug(
        `Cache SET failed for key "${key}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async del(...keys: string[]): Promise<void> {
    const validKeys = keys.filter((key) => key.length > 0);
    if (validKeys.length === 0) {
      return;
    }

    try {
      await this.ensureConnected();
      await this.client.del(...validKeys);
    } catch (err) {
      this.logger.debug(
        `Cache DEL failed for keys [${validKeys.join(', ')}]: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async invalidateProduct(id: string, slug?: string): Promise<void> {
    const keys = [CATALOG_CACHE_KEYS.productById(id)];
    if (slug) {
      keys.push(CATALOG_CACHE_KEYS.productBySlug(slug));
    }
    await this.del(...keys);
  }

  async invalidateCategories(): Promise<void> {
    await this.del(CATALOG_CACHE_KEYS.CATEGORIES_ACTIVE);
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
