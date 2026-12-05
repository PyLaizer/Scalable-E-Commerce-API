import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const redisKey = `throttler:${throttlerName}:${key}`;
    const blockKey = `${redisKey}:blocked`;

    try {
      if (blockDuration > 0) {
        const blockTtlMs = await this.redis.pttl(blockKey);
        if (blockTtlMs > 0) {
          return {
            totalHits: limit + 1,
            timeToExpire: Math.ceil(blockTtlMs / 1000),
            isBlocked: true,
            timeToBlockExpire: Math.ceil(blockTtlMs / 1000),
          };
        }
      }

      const totalHits = await this.redis.incr(redisKey);

      if (totalHits === 1) {
        await this.redis.pexpire(redisKey, ttl);
      }

      const pttl = await this.redis.pttl(redisKey);
      const remainingMs = pttl > 0 ? pttl : ttl;
      const timeToExpire = Math.ceil(remainingMs / 1000);

      let isBlocked = false;
      let timeToBlockExpire = 0;

      if (totalHits > limit && blockDuration > 0) {
        await this.redis.set(blockKey, '1', 'PX', blockDuration);
        isBlocked = true;
        timeToBlockExpire = Math.ceil(blockDuration / 1000);
      }

      return {
        totalHits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Redis throttler storage unavailable (failing open for key "${redisKey}"): ${message}`,
      );

      return {
        totalHits: 0,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
