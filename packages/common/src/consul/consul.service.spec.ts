import { Logger } from '@nestjs/common';
import { ConsulService } from './consul.service';
import type { ConsulModuleOptions, ConsulServiceRegistration } from './consul.types';

function createMockResponse(options: {
  ok: boolean;
  status?: number;
  statusText?: string;
  jsonData?: unknown;
  textData?: string;
}): Response {
  const { ok, status = ok ? 200 : 500, statusText = ok ? 'OK' : 'Error', jsonData, textData } =
    options;

  return {
    ok,
    status,
    statusText,
    json: jest.fn<Promise<unknown>, []>().mockResolvedValue(jsonData),
    text: jest.fn<Promise<string>, []>().mockResolvedValue(textData ?? ''),
  } as unknown as Response;
}

describe('ConsulService', () => {
  const baseOptions: ConsulModuleOptions = {
    host: 'localhost',
    port: 8500,
    protocol: 'http',
  };

  let fetchSpy: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('registerService', () => {
    it('sends the expected PUT payload to Consul agent register endpoint', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: true }));
      const service = new ConsulService(baseOptions);

      const registration: ConsulServiceRegistration = {
        id: 'auth-service-1',
        name: 'auth-service',
        address: '127.0.0.1',
        port: 3001,
        tags: ['v1', 'auth'],
        healthCheckUrl: 'http://127.0.0.1:3001/health',
      };

      await service.registerService(registration);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('http://localhost:8500/v1/agent/service/register');
      expect(init?.method).toBe('PUT');
      expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(init?.signal).toBeDefined();
      expect(JSON.parse(String(init?.body))).toEqual({
        ID: 'auth-service-1',
        Name: 'auth-service',
        Address: '127.0.0.1',
        Port: 3001,
        Tags: ['v1', 'auth'],
        Check: {
          HTTP: 'http://127.0.0.1:3001/health',
          Interval: '10s',
          DeregisterCriticalServiceAfter: '1m',
        },
      });
    });

    it('throws when Consul returns a non-OK response', async () => {
      fetchSpy.mockResolvedValueOnce(
        createMockResponse({ ok: false, status: 500, statusText: 'Internal Server Error' }),
      );
      const service = new ConsulService(baseOptions);

      await expect(
        service.registerService({
          id: 'auth-1',
          name: 'auth-service',
          address: '127.0.0.1',
          port: 3001,
        }),
      ).rejects.toThrow('Consul registerService failed with status 500 Internal Server Error');
    });
  });

  describe('deregisterService', () => {
    it('sends a PUT request to the Consul deregister endpoint', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: true }));
      const service = new ConsulService(baseOptions);

      await service.deregisterService('auth-service/1');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('http://localhost:8500/v1/agent/service/deregister/auth-service%2F1');
      expect(init?.method).toBe('PUT');
      expect(init?.signal).toBeDefined();
    });
  });

  describe('discoverServiceInstances', () => {
    it('parses Consul health entries accurately using Service.Address or Node.Address', async () => {
      fetchSpy.mockResolvedValueOnce(
        createMockResponse({
          ok: true,
          jsonData: [
            {
              Node: { Address: '10.0.0.1' },
              Service: {
                ID: 'catalog-1',
                Service: 'catalog-service',
                Address: '10.0.0.10',
                Port: 3002,
              },
            },
            {
              Node: { Address: '10.0.0.2' },
              Service: {
                ID: 'catalog-2',
                Service: 'catalog-service',
                Address: '',
                Port: 3003,
              },
            },
          ],
        }),
      );

      const service = new ConsulService(baseOptions);
      const instances = await service.discoverServiceInstances('catalog-service');

      expect(fetchSpy).toHaveBeenCalledWith(
        'http://localhost:8500/v1/health/service/catalog-service?passing=true',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(instances).toEqual([
        {
          id: 'catalog-1',
          service: 'catalog-service',
          address: '10.0.0.10',
          port: 3002,
          url: 'http://10.0.0.10:3002',
        },
        {
          id: 'catalog-2',
          service: 'catalog-service',
          address: '10.0.0.2',
          port: 3003,
          url: 'http://10.0.0.2:3003',
        },
      ]);
    });
  });

  describe('resolveServiceUrl', () => {
    it('round-robins across multiple healthy instances', async () => {
      const consulEntries = [
        {
          Node: { Address: '10.0.0.1' },
          Service: {
            ID: 'order-1',
            Service: 'order-service',
            Address: '10.0.0.1',
            Port: 3004,
          },
        },
        {
          Node: { Address: '10.0.0.2' },
          Service: {
            ID: 'order-2',
            Service: 'order-service',
            Address: '10.0.0.2',
            Port: 3005,
          },
        },
      ];

      fetchSpy.mockImplementation(() =>
        Promise.resolve(createMockResponse({ ok: true, jsonData: consulEntries })),
      );

      const service = new ConsulService(baseOptions);

      const first = await service.resolveServiceUrl('order-service');
      const second = await service.resolveServiceUrl('order-service');
      const third = await service.resolveServiceUrl('order-service');

      expect(first).toBe('http://10.0.0.1:3004');
      expect(second).toBe('http://10.0.0.2:3005');
      expect(third).toBe('http://10.0.0.1:3004');
    });

    it('falls back to fallbackUrl when Consul fails', async () => {
      fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const service = new ConsulService(baseOptions);

      const resolved = await service.resolveServiceUrl(
        'auth-service',
        'http://localhost:3001',
      );

      expect(resolved).toBe('http://localhost:3001');
    });

    it('falls back to fallbackUrl when Consul returns an empty instance list', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: true, jsonData: [] }));
      const service = new ConsulService(baseOptions);

      const resolved = await service.resolveServiceUrl(
        'auth-service',
        'http://localhost:3001',
      );

      expect(resolved).toBe('http://localhost:3001');
    });

    it('throws when no instances are available and no fallbackUrl is provided', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: true, jsonData: [] }));
      const service = new ConsulService(baseOptions);

      await expect(service.resolveServiceUrl('payment-service')).rejects.toThrow(
        'No healthy instances available for service "payment-service"',
      );
    });
  });

  describe('checkHealth', () => {
    it('returns true when Consul responds with a non-empty leader string', async () => {
      fetchSpy.mockResolvedValueOnce(
        createMockResponse({ ok: true, textData: '"127.0.0.1:8300"' }),
      );
      const service = new ConsulService(baseOptions);

      await expect(service.checkHealth()).resolves.toBe(true);
    });

    it('returns false when Consul responds with an empty leader string', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: true, textData: '""' }));
      const service = new ConsulService(baseOptions);

      await expect(service.checkHealth()).resolves.toBe(false);
    });

    it('returns false when Consul returns non-OK or network error', async () => {
      fetchSpy.mockResolvedValueOnce(createMockResponse({ ok: false, status: 503 }));
      const service = new ConsulService(baseOptions);

      await expect(service.checkHealth()).resolves.toBe(false);

      fetchSpy.mockRejectedValueOnce(new Error('Network error'));
      await expect(service.checkHealth()).resolves.toBe(false);
    });
  });

  describe('lifecycle hooks', () => {
    it('registers on module init and deregisters on shutdown when service config is provided', async () => {
      fetchSpy.mockResolvedValue(createMockResponse({ ok: true }));

      const service = new ConsulService({
        ...baseOptions,
        service: {
          id: 'gateway-1',
          name: 'api-gateway',
          address: '127.0.0.1',
          port: 3000,
        },
      });

      await service.onModuleInit();
      await service.onApplicationShutdown();

      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        'http://localhost:8500/v1/agent/service/register',
        expect.objectContaining({ method: 'PUT' }),
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        'http://localhost:8500/v1/agent/service/deregister/gateway-1',
        expect.objectContaining({ method: 'PUT' }),
      );
    });

    it('does not throw during onModuleInit if Consul is unreachable', async () => {
      fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      const service = new ConsulService({
        ...baseOptions,
        service: {
          id: 'gateway-1',
          name: 'api-gateway',
          address: '127.0.0.1',
          port: 3000,
        },
      });

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });
  });
});
