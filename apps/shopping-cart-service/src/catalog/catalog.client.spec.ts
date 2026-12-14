import { ServiceUnavailableException } from '@nestjs/common';
import type { ConsulService } from '@ecommerce/common';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import type { CartConfig } from '../config/cart.config';
import { CatalogClient } from './catalog.client';

interface MockConsulService {
  resolveServiceUrl: jest.Mock<Promise<string>, [string, string?]>;
}

function createJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn<Promise<unknown>, []>().mockResolvedValue(body),
  } as unknown as Response;
}

describe('CatalogClient', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock<
    Promise<Response>,
    [string | URL | Request, RequestInit?]
  >;
  let consulService: MockConsulService;
  let client: CatalogClient;

  const config: CartConfig = {
    nodeEnv: 'test',
    catalogServiceFallbackUrl: 'http://localhost:3002',
  } as CartConfig;

  beforeEach(() => {
    fetchMock = jest.fn<
      Promise<Response>,
      [string | URL | Request, RequestInit?]
    >();
    global.fetch = fetchMock as unknown as typeof fetch;

    consulService = {
      resolveServiceUrl: jest
        .fn<Promise<string>, [string, string?]>()
        .mockResolvedValue('http://catalog-instance:3002'),
    };

    client = new CatalogClient(
      consulService as unknown as ConsulService,
      config,
    );
  });

  afterEach(() => {
    client.onApplicationShutdown();
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('resolves URL via Consul, forwards x-correlation-id, and maps primary image and availableQuantity', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse([
        {
          id: 'prod-1',
          sku: 'SKU-001',
          name: 'Mechanical Keyboard',
          priceCents: 12999,
          currency: 'USD',
          availableQuantity: 14,
          isActive: true,
          images: [
            {
              key: 'img-1',
              url: 'https://cdn.example.com/secondary.png',
              isPrimary: false,
            },
            {
              key: 'img-2',
              url: 'https://cdn.example.com/primary.png',
              isPrimary: true,
            },
          ],
        },
        {
          id: 'prod-2',
          sku: 'SKU-002',
          name: 'Wireless Mouse',
          priceCents: 5999,
          currency: 'USD',
          availableQuantity: 7,
          isActive: true,
          images: [
            {
              key: 'img-3',
              url: 'https://cdn.example.com/fallback.png',
              isPrimary: false,
            },
          ],
        },
      ]),
    );

    const result = await client.getProductsBatch(
      ['prod-1', 'prod-2', 'prod-1'],
      'corr-123',
    );

    expect(consulService.resolveServiceUrl).toHaveBeenCalledWith(
      'product-catalog-service',
      'http://localhost:3002',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://catalog-instance:3002/api/v1/products/batch',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          [CORRELATION_ID_HEADER]: 'corr-123',
        },
        body: JSON.stringify({ productIds: ['prod-1', 'prod-2'] }),
      },
    );

    expect(result.size).toBe(2);
    expect(result.get('prod-1')).toEqual({
      id: 'prod-1',
      sku: 'SKU-001',
      name: 'Mechanical Keyboard',
      priceCents: 12999,
      currency: 'USD',
      availableQuantity: 14,
      isActive: true,
      imageUrl: 'https://cdn.example.com/primary.png',
    });
    expect(result.get('prod-2')).toEqual({
      id: 'prod-2',
      sku: 'SKU-002',
      name: 'Wireless Mouse',
      priceCents: 5999,
      currency: 'USD',
      availableQuantity: 7,
      isActive: true,
      imageUrl: 'https://cdn.example.com/fallback.png',
    });
  });

  it('returns an empty map without calling fetch when input array is empty', async () => {
    const result = await client.getProductsBatch([]);

    expect(result.size).toBe(0);
    expect(consulService.resolveServiceUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getProductById returns matching product or null when not found', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse([
        {
          id: 'prod-1',
          sku: 'SKU-001',
          name: 'USB-C Hub',
          priceCents: 4500,
          currency: 'USD',
          availableQuantity: 25,
          isActive: true,
          images: [],
        },
      ]),
    );

    const found = await client.getProductById('prod-1', 'corr-abc');
    expect(found).toEqual({
      id: 'prod-1',
      sku: 'SKU-001',
      name: 'USB-C Hub',
      priceCents: 4500,
      currency: 'USD',
      availableQuantity: 25,
      isActive: true,
    });

    fetchMock.mockResolvedValueOnce(createJsonResponse([]));
    const missing = await client.getProductById('prod-missing');
    expect(missing).toBeNull();
  });

  it('trips the circuit breaker open after repeated 5xx failures and fails fast with 503', async () => {
    fetchMock.mockResolvedValue(createJsonResponse({ message: 'Down' }, 503));

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(client.getProductsBatch(['prod-1'])).rejects.toThrow(
        ServiceUnavailableException,
      );
    }

    expect(fetchMock).toHaveBeenCalledTimes(5);

    // Circuit is now OPEN — subsequent call must fail fast without hitting fetch
    await expect(client.getProductsBatch(['prod-1'])).rejects.toThrow(
      new ServiceUnavailableException(
        'Product Catalog service is temporarily unavailable',
      ),
    );
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
