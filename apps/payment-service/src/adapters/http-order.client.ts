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
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import type {
  OrderServicePort,
  OrderSummary,
} from '../ports/order-service.port';

const ORDER_SERVICE_NAME = 'order-service';
const SERVICE_UNAVAILABLE_MESSAGE = 'Order service is temporarily unavailable';

interface OrderRequest {
  orderId: string;
  user: AuthenticatedUser;
  correlationId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getErrorCode(err: unknown): string | undefined {
  if (isRecord(err) && typeof err['code'] === 'string') {
    return err['code'];
  }
  return undefined;
}

function parseOrderSummary(raw: unknown): OrderSummary {
  const payload = isRecord(raw) && isRecord(raw['data']) ? raw['data'] : raw;

  if (!isRecord(payload)) {
    throw new Error('Unexpected non-object response from Order service');
  }

  const id = payload['id'];
  const userId = payload['userId'];
  const status = payload['status'];
  const totalAmountCents = payload['totalAmountCents'];
  const currency = payload['currency'];

  if (
    typeof id !== 'string' ||
    typeof userId !== 'string' ||
    typeof status !== 'string' ||
    typeof totalAmountCents !== 'number' ||
    !Number.isFinite(totalAmountCents) ||
    typeof currency !== 'string'
  ) {
    throw new Error('Missing required fields in Order service response');
  }

  return {
    id,
    userId,
    status,
    totalAmountCents,
    currency,
  };
}

@Injectable()
export class HttpOrderClient
  implements OrderServicePort, OnApplicationShutdown
{
  private readonly logger = new Logger(HttpOrderClient.name);
  private readonly breaker: CircuitBreaker<[OrderRequest], OrderSummary | null>;

  constructor(
    private readonly consulService: ConsulService,
    @Inject(PAYMENT_CONFIG)
    private readonly config: PaymentConfig,
  ) {
    this.breaker = new CircuitBreaker<[OrderRequest], OrderSummary | null>(
      (request: OrderRequest) => this.fetchOrderById(request),
      {
        name: ORDER_SERVICE_NAME,
        timeout: 5000,
        errorThresholdPercentage: 50,
        resetTimeout: 30_000,
        volumeThreshold: 5,
      },
    );

    this.breaker.on('open', () => {
      this.logger.warn(
        `Circuit breaker OPEN for downstream service "${ORDER_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('halfOpen', () => {
      this.logger.log(
        `Circuit breaker HALF-OPEN for downstream service "${ORDER_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('close', () => {
      this.logger.log(
        `Circuit breaker CLOSED for downstream service "${ORDER_SERVICE_NAME}"`,
      );
    });
  }

  onApplicationShutdown(): void {
    this.breaker.shutdown();
  }

  async getOrderById(
    orderId: string,
    user: AuthenticatedUser,
    correlationId?: string,
  ): Promise<OrderSummary | null> {
    try {
      return await this.breaker.fire({
        orderId,
        user,
        ...(correlationId !== undefined ? { correlationId } : {}),
      });
    } catch (error: unknown) {
      const code = getErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Order lookup failed for order "${orderId}"${code ? ` (${code})` : ''}: ${message}`,
      );
      throw new ServiceUnavailableException(SERVICE_UNAVAILABLE_MESSAGE);
    }
  }

  private async fetchOrderById(
    request: OrderRequest,
  ): Promise<OrderSummary | null> {
    const baseUrl = await this.consulService.resolveServiceUrl(
      ORDER_SERVICE_NAME,
      this.config.orderServiceFallbackUrl,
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

    const response = await fetch(
      `${normalizedBaseUrl}/api/v1/orders/${encodeURIComponent(request.orderId)}`,
      {
        method: 'GET',
        headers,
      },
    );

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`Order service responded with HTTP ${response.status}`);
    }

    const rawBody: unknown = await response.json();
    return parseOrderSummary(rawBody);
  }
}
