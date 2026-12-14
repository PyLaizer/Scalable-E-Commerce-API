import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import Redis from 'ioredis';
import {
  NOTIFICATION_CONFIG,
  type NotificationConfig,
} from '../config/notification.config';
import type { DedupStorePort } from '../ports/dedup-store.port';
import type { UserContact } from '../ports/user-contact.port';

const DEDUP_KEY_PREFIX = 'notif:sent:';
const CONTACT_KEY_PREFIX = 'notif:contact:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseUserContact(raw: string): UserContact | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }

    const userId = parsed['userId'];
    const email = parsed['email'];
    const firstName = parsed['firstName'];
    const lastName = parsed['lastName'];
    const phone = parsed['phone'];

    if (
      typeof userId !== 'string' ||
      typeof email !== 'string' ||
      typeof firstName !== 'string'
    ) {
      return null;
    }

    return {
      userId,
      email,
      firstName,
      ...(typeof lastName === 'string' ? { lastName } : {}),
      ...(typeof phone === 'string' || phone === null ? { phone } : {}),
    };
  } catch {
    return null;
  }
}

@Injectable()
export class RedisStateAdapter implements DedupStorePort, OnApplicationShutdown {
  private readonly logger = new Logger(RedisStateAdapter.name);
  private readonly client: Redis;

  constructor(
    @Inject(NOTIFICATION_CONFIG)
    private readonly config: NotificationConfig,
  ) {
    this.client = new Redis(this.config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
    });

    this.client.on('error', (error: Error) => {
      this.logger.warn(`Redis connection error: ${error.message}`);
    });
  }

  async hasProcessed(eventId: string): Promise<boolean> {
    try {
      const exists = await this.client.exists(`${DEDUP_KEY_PREFIX}${eventId}`);
      return exists === 1;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Redis hasProcessed failed for eventId="${eventId}" (failing open): ${message}`,
      );
      return false;
    }
  }

  async markProcessed(eventId: string): Promise<void> {
    try {
      await this.client.set(
        `${DEDUP_KEY_PREFIX}${eventId}`,
        '1',
        'EX',
        this.config.dedupTtlSeconds,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Redis markProcessed failed for eventId="${eventId}" (failing open): ${message}`,
      );
    }
  }

  async getCachedContact(userId: string): Promise<UserContact | null> {
    try {
      const raw = await this.client.get(`${CONTACT_KEY_PREFIX}${userId}`);
      if (!raw) {
        return null;
      }
      return parseUserContact(raw);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Redis getCachedContact failed for userId="${userId}" (failing open): ${message}`,
      );
      return null;
    }
  }

  async setCachedContact(contact: UserContact): Promise<void> {
    try {
      await this.client.set(
        `${CONTACT_KEY_PREFIX}${contact.userId}`,
        JSON.stringify(contact),
        'EX',
        this.config.contactCacheTtlSeconds,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Redis setCachedContact failed for userId="${contact.userId}" (failing open): ${message}`,
      );
    }
  }

  async checkHealth(): Promise<boolean> {
    try {
      const result = await this.client.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
