import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConsulService } from '@ecommerce/common';
import CircuitBreaker from 'opossum';
import {
  NOTIFICATION_CONFIG,
  type NotificationConfig,
} from '../config/notification.config';
import type { UserContact, UserContactPort } from '../ports/user-contact.port';
import { RedisStateAdapter } from './redis-state.adapter';

const USER_SERVICE_NAME = 'user-service';
const HTTP_TIMEOUT_MS = 5000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseInternalUserResponse(
  raw: unknown,
  fallbackUserId: string,
): UserContact | null {
  if (!isRecord(raw)) {
    return null;
  }

  const candidate = isRecord(raw['data']) ? raw['data'] : raw;
  const idValue = candidate['id'] ?? candidate['userId'] ?? fallbackUserId;
  const email = candidate['email'];
  const firstName = candidate['firstName'];
  const lastName = candidate['lastName'];
  const phone = candidate['phone'];

  if (
    typeof idValue !== 'string' ||
    typeof email !== 'string' ||
    typeof firstName !== 'string'
  ) {
    return null;
  }

  return {
    userId: idValue,
    email,
    firstName,
    ...(typeof lastName === 'string' ? { lastName } : {}),
    ...(typeof phone === 'string' || phone === null ? { phone } : {}),
  };
}

@Injectable()
export class HttpUserContactAdapter
  implements UserContactPort, OnApplicationShutdown
{
  private readonly logger = new Logger(HttpUserContactAdapter.name);
  private readonly breaker: CircuitBreaker<
    [userId: string, correlationId?: string],
    UserContact | null
  >;

  constructor(
    @Inject(NOTIFICATION_CONFIG)
    private readonly config: NotificationConfig,
    private readonly redisState: RedisStateAdapter,
    private readonly consulService: ConsulService,
  ) {
    this.breaker = new CircuitBreaker(
      (userId: string, correlationId?: string) =>
        this.fetchContactFromUserService(userId, correlationId),
      {
        timeout: HTTP_TIMEOUT_MS,
        errorThresholdPercentage: 50,
        resetTimeout: 15_000,
        volumeThreshold: 5,
      },
    );

    this.breaker.on('open', () => {
      this.logger.warn(
        `Circuit breaker OPEN for ${USER_SERVICE_NAME} contact lookups`,
      );
    });

    this.breaker.on('halfOpen', () => {
      this.logger.log(
        `Circuit breaker HALF-OPEN for ${USER_SERVICE_NAME} contact lookups`,
      );
    });

    this.breaker.on('close', () => {
      this.logger.log(
        `Circuit breaker CLOSED for ${USER_SERVICE_NAME} contact lookups`,
      );
    });
  }

  async cacheContact(contact: UserContact): Promise<void> {
    await this.redisState.setCachedContact(contact);
  }

  async resolveContact(
    userId: string,
    correlationId?: string,
  ): Promise<UserContact | null> {
    const cached = await this.redisState.getCachedContact(userId);
    if (cached) {
      return cached;
    }

    try {
      const contact = await this.breaker.fire(userId, correlationId);
      if (contact) {
        await this.redisState.setCachedContact(contact);
      }
      return contact;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to resolve contact for userId="${userId}" from ${USER_SERVICE_NAME}: ${message}`,
      );
      return null;
    }
  }

  private async fetchContactFromUserService(
    userId: string,
    correlationId?: string,
  ): Promise<UserContact | null> {
    const baseUrl = await this.consulService.resolveServiceUrl(
      USER_SERVICE_NAME,
      this.config.userServiceFallbackUrl,
    );

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (correlationId) {
      headers['x-correlation-id'] = correlationId;
    }

    const response = await fetch(
      `${baseUrl}/api/v1/users/internal/${encodeURIComponent(userId)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      },
    );

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `${USER_SERVICE_NAME} returned HTTP ${response.status} ${response.statusText}`,
      );
    }

    const body: unknown = await response.json();
    const contact = parseInternalUserResponse(body, userId);
    if (!contact) {
      throw new Error(
        `Invalid user contact payload received from ${USER_SERVICE_NAME} for userId="${userId}"`,
      );
    }

    return contact;
  }

  onApplicationShutdown(): void {
    this.breaker.shutdown();
  }
}
