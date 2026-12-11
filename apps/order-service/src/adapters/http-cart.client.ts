import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { ConsulService } from '@ecommerce/common';
import type { AuthenticatedUser } from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { ORDER_CONFIG, type OrderConfig } from '../config/order.config';
import type {
  CartServicePort,
  CartSnapshot,
  CartSnapshotItem,
} from '../ports/cart-service.port';

const SHOPPING_CART_SERVICE_NAME = 'shopping-cart-service';
const SERVICE_UNAVAILABLE_MESSAGE =
  'Shopping Cart service is temporarily unavailable';

interface CartRequest {
  user: AuthenticatedUser;
  correlationId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getErrorCode(err: unknown): string | undefined {
  if (isRecord(err) && typeof err['code'] === 'string') {
    return err['code'];
  }
  return undefined;
}

function parseCartItem(raw: unknown): CartSnapshotItem | null {
  if (!isRecord(raw)) {
    return null;
  }

  const productId = raw['productId'];
  const sku = raw['sku'];
  const name = raw['name'];
  const unitPriceCents = raw['unitPriceCents'];
  const currency = raw['currency'];
  const quantity = raw['quantity'];
  const lineTotalCents = raw['lineTotalCents'];

  if (
    typeof productId !== 'string' ||
    typeof sku !== 'string' ||
    typeof name !== 'string' ||
    typeof unitPriceCents !== 'number' ||
    !Number.isFinite(unitPriceCents) ||
    typeof currency !== 'string' ||
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    typeof lineTotalCents !== 'number' ||
    !Number.isFinite(lineTotalCents)
  ) {
    return null;
  }

  return {
    productId,
    sku,
    name,
    unitPriceCents,
    currency,
    quantity,
    lineTotalCents,
  };
}

function parseCartSnapshot(raw: unknown, fallbackUserId: string): CartSnapshot {
  const payload =
    isRecord(raw) && isRecord(raw['data']) ? raw['data'] : raw;

  if (!isRecord(payload)) {
    throw new Error('Unexpected non-object response from Shopping Cart service');
  }

  const rawItems = payload['items'];
  if (!Array.isArray(rawItems)) {
    throw new Error('Missing items array in Shopping Cart response');
  }

  const items: CartSnapshotItem[] = [];
  for (const entry of rawItems) {
    const parsed = parseCartItem(entry);
    if (parsed !== null) {
      items.push(parsed);
    }
  }

  const userId =
    typeof payload['userId'] === 'string' ? payload['userId'] : fallbackUserId;
  const subtotalCents =
    typeof payload['subtotalCents'] === 'number' &&
    Number.isFinite(payload['subtotalCents'])
      ? payload['subtotalCents']
      : items.reduce((sum, item) => sum + item.lineTotalCents, 0);
  const totalItems =
    typeof payload['totalItems'] === 'number' &&
    Number.isFinite(payload['totalItems'])
      ? payload['totalItems']
      : items.reduce((sum, item) => sum + item.quantity, 0);
  const currency =
    typeof payload['currency'] === 'string'
      ? payload['currency']
      : items[0]?.currency ?? 'USD';
  const stale = typeof payload['stale'] === 'boolean' ? payload['stale'] : false;

  return {
    userId,
    items,
    subtotalCents,
    totalItems,
    currency,
    stale,
  };
}

@Injectable()
export class HttpCartClient implements CartServicePort, OnApplicationShutdown {
  private readonly logger = new Logger(HttpCartClient.name);
  private readonly breaker: CircuitBreaker<[CartRequest], CartSnapshot>;

  constructor(
    private readonly consulService: ConsulService,
    @Inject(ORDER_CONFIG)
    private readonly config: OrderConfig,
  ) {
    this.breaker = new CircuitBreaker<[CartRequest], CartSnapshot>(
      (request: CartRequest) => this.fetchUserCart(request),
      {
        name: SHOPPING_CART_SERVICE_NAME,
        timeout: 5000,
        errorThresholdPercentage: 50,
        resetTimeout: 30_000,
        volumeThreshold: 5,
      },
    );

    this.breaker.on('open', () => {
      this.logger.warn(
        `Circuit breaker OPEN for downstream service "${SHOPPING_CART_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('halfOpen', () => {
      this.logger.log(
        `Circuit breaker HALF-OPEN for downstream service "${SHOPPING_CART_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('close', () => {
      this.logger.log(
        `Circuit breaker CLOSED for downstream service "${SHOPPING_CART_SERVICE_NAME}"`,
      );
    });
  }

  onApplicationShutdown(): void {
    this.breaker.shutdown();
  }

  async getUserCart(
    user: AuthenticatedUser,
    correlationId?: string,
  ): Promise<CartSnapshot> {
    try {
      return await this.breaker.fire({
        user,
        ...(correlationId !== undefined ? { correlationId } : {}),
      });
    } catch (error: unknown) {
      const code = getErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Shopping Cart lookup failed${code ? ` (${code})` : ''}: ${message}`,
      );
      throw new ServiceUnavailableException(SERVICE_UNAVAILABLE_MESSAGE);
    }
  }

  private async fetchUserCart(request: CartRequest): Promise<CartSnapshot> {
    const baseUrl = await this.consulService.resolveServiceUrl(
      SHOPPING_CART_SERVICE_NAME,
      this.config.cartServiceFallbackUrl,
    );
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-user-id': request.user.userId,
      'x-user-email': request.user.email,
      'x-user-role': request.user.role,
      ...(request.correlationId
        ? { [CORRELATION_ID_HEADER]: request.correlationId }
        : {}),
    };

    const response = await fetch(`${normalizedBaseUrl}/api/v1/cart`, {
      method: 'GET',
      headers,
    });

    if (!response.ok) {
      throw new Error(
        `Shopping Cart service responded with HTTP ${response.status}`,
      );
    }

    const rawBody: unknown = await response.json();
    return parseCartSnapshot(rawBody, request.user.userId);
  }
}
