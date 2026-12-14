import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { ConsulService } from '@ecommerce/common';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { CART_CONFIG, type CartConfig } from '../config/cart.config';
import type { CatalogProductSnapshot } from './catalog.types';

const PRODUCT_CATALOG_SERVICE_NAME = 'product-catalog-service';
const SERVICE_UNAVAILABLE_MESSAGE =
  'Product Catalog service is temporarily unavailable';

interface CatalogBatchRequest {
  productIds: string[];
  correlationId?: string;
}

interface ParsedProductImage {
  url: string;
  isPrimary: boolean;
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

function parsePrimaryImageUrl(rawImages: unknown): string | undefined {
  if (!Array.isArray(rawImages)) {
    return undefined;
  }

  const images: ParsedProductImage[] = [];
  for (const entry of rawImages) {
    if (!isRecord(entry)) {
      continue;
    }
    const url = entry['url'];
    if (typeof url === 'string' && url.length > 0) {
      images.push({
        url,
        isPrimary: entry['isPrimary'] === true,
      });
    }
  }

  return images.find((image) => image.isPrimary)?.url ?? images[0]?.url;
}

function parseProductSnapshot(raw: unknown): CatalogProductSnapshot | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = raw['id'];
  const sku = raw['sku'];
  const name = raw['name'];
  const priceCents = raw['priceCents'];
  const currency = raw['currency'];
  const availableQuantity = raw['availableQuantity'];
  const isActive = raw['isActive'];

  if (
    typeof id !== 'string' ||
    typeof sku !== 'string' ||
    typeof name !== 'string' ||
    typeof priceCents !== 'number' ||
    !Number.isFinite(priceCents) ||
    typeof currency !== 'string' ||
    typeof availableQuantity !== 'number' ||
    !Number.isFinite(availableQuantity) ||
    typeof isActive !== 'boolean'
  ) {
    return null;
  }

  const imageUrl = parsePrimaryImageUrl(raw['images']);

  return {
    id,
    sku,
    name,
    priceCents,
    currency,
    availableQuantity,
    isActive,
    ...(imageUrl !== undefined ? { imageUrl } : {}),
  };
}

@Injectable()
export class CatalogClient implements OnApplicationShutdown {
  private readonly logger = new Logger(CatalogClient.name);
  private readonly breaker: CircuitBreaker<
    [CatalogBatchRequest],
    Map<string, CatalogProductSnapshot>
  >;

  constructor(
    private readonly consulService: ConsulService,
    @Inject(CART_CONFIG)
    private readonly config: CartConfig,
  ) {
    this.breaker = new CircuitBreaker<
      [CatalogBatchRequest],
      Map<string, CatalogProductSnapshot>
    >((request: CatalogBatchRequest) => this.fetchProductsBatch(request), {
      name: PRODUCT_CATALOG_SERVICE_NAME,
      timeout: 5000,
      errorThresholdPercentage: 50,
      resetTimeout: 30_000,
      volumeThreshold: 5,
    });

    this.breaker.on('open', () => {
      this.logger.warn(
        `Circuit breaker OPEN for downstream service "${PRODUCT_CATALOG_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('halfOpen', () => {
      this.logger.log(
        `Circuit breaker HALF-OPEN for downstream service "${PRODUCT_CATALOG_SERVICE_NAME}"`,
      );
    });

    this.breaker.on('close', () => {
      this.logger.log(
        `Circuit breaker CLOSED for downstream service "${PRODUCT_CATALOG_SERVICE_NAME}"`,
      );
    });
  }

  onApplicationShutdown(): void {
    this.breaker.shutdown();
  }

  async getProductsBatch(
    productIds: string[],
    correlationId?: string,
  ): Promise<Map<string, CatalogProductSnapshot>> {
    const uniqueIds = Array.from(
      new Set(productIds.filter((id) => id.trim().length > 0)),
    );

    if (uniqueIds.length === 0) {
      return new Map<string, CatalogProductSnapshot>();
    }

    try {
      return await this.breaker.fire({
        productIds: uniqueIds,
        ...(correlationId !== undefined ? { correlationId } : {}),
      });
    } catch (error: unknown) {
      const code = getErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Product Catalog batch request failed${code ? ` (${code})` : ''}: ${message}`,
      );
      throw new ServiceUnavailableException(SERVICE_UNAVAILABLE_MESSAGE);
    }
  }

  async getProductById(
    productId: string,
    correlationId?: string,
  ): Promise<CatalogProductSnapshot | null> {
    const products = await this.getProductsBatch([productId], correlationId);
    return products.get(productId) ?? null;
  }

  private async fetchProductsBatch(
    request: CatalogBatchRequest,
  ): Promise<Map<string, CatalogProductSnapshot>> {
    const baseUrl = await this.consulService.resolveServiceUrl(
      PRODUCT_CATALOG_SERVICE_NAME,
      this.config.catalogServiceFallbackUrl,
    );
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(request.correlationId
        ? { [CORRELATION_ID_HEADER]: request.correlationId }
        : {}),
    };

    const response = await fetch(`${normalizedBaseUrl}/api/v1/products/batch`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productIds: request.productIds }),
    });

    if (!response.ok) {
      if (response.status >= 500) {
        throw new Error(
          `Product Catalog service responded with HTTP ${response.status}`,
        );
      }
      this.logger.warn(
        `Product Catalog batch endpoint returned HTTP ${response.status}; returning empty snapshot map`,
      );
      return new Map<string, CatalogProductSnapshot>();
    }

    const rawBody: unknown = await response.json();
    if (!Array.isArray(rawBody)) {
      throw new Error('Unexpected non-array response from Product Catalog batch endpoint');
    }

    const snapshots = new Map<string, CatalogProductSnapshot>();
    for (const item of rawBody) {
      const snapshot = parseProductSnapshot(item);
      if (snapshot !== null) {
        snapshots.set(snapshot.id, snapshot);
      }
    }

    return snapshots;
  }
}
