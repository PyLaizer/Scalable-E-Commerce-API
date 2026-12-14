import { Logger } from '@nestjs/common';
import type { ConsulService } from '@ecommerce/common';
import nodemailer from 'nodemailer';
import type { NotificationConfig } from '../config/notification.config';
import type { UserContact } from '../ports/user-contact.port';
import { ConsoleSmsAdapter } from './console-sms.adapter';
import { HttpUserContactAdapter } from './http-user-contact.adapter';
import { NodemailerEmailAdapter } from './nodemailer-email.adapter';
import type { RedisStateAdapter } from './redis-state.adapter';

jest.mock('nodemailer', () => ({
  __esModule: true,
  default: {
    createTransport: jest.fn(),
  },
}));

function buildTestConfig(): NotificationConfig {
  return {
    port: 3006,
    nodeEnv: 'test',
    logLevel: 'silent',
    redisUrl: 'redis://localhost:6379',
    rabbitmqUrl: 'amqp://guest:guest@localhost:5672',
    consulHost: 'localhost',
    consulPort: 8500,
    userServiceFallbackUrl: 'http://localhost:3001',
    smtp: {
      host: 'localhost',
      port: 1025,
      secure: false,
      from: 'no-reply@scalable-ecommerce.local',
    },
    dedupTtlSeconds: 604_800,
    contactCacheTtlSeconds: 2_592_000,
  };
}

describe('Hexagonal Adapters', () => {
  describe('NodemailerEmailAdapter', () => {
    const sendMailMock = jest.fn();
    const closeMock = jest.fn();

    beforeEach(() => {
      sendMailMock.mockResolvedValue({ messageId: 'msg-1' });
      (nodemailer.createTransport as jest.Mock).mockReturnValue({
        sendMail: sendMailMock,
        close: closeMock,
      });
    });

    it('sends email with configured sender and correlation header', async () => {
      const adapter = new NodemailerEmailAdapter(buildTestConfig());

      await adapter.sendEmail({
        to: 'user@example.com',
        subject: 'Hello',
        html: '<p>Hello</p>',
        text: 'Hello',
        correlationId: 'corr-123',
      });

      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        host: 'localhost',
        port: 1025,
        secure: false,
      });

      expect(sendMailMock).toHaveBeenCalledWith({
        from: 'no-reply@scalable-ecommerce.local',
        to: 'user@example.com',
        subject: 'Hello',
        html: '<p>Hello</p>',
        text: 'Hello',
        headers: {
          'X-Correlation-ID': 'corr-123',
        },
      });

      adapter.onApplicationShutdown();
      expect(closeMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('ConsoleSmsAdapter', () => {
    it('logs structured SMS payload via Nest Logger', async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      const adapter = new ConsoleSmsAdapter();
      await adapter.sendSms({
        to: '+15551234567',
        message: 'Order #123 shipped',
        correlationId: 'corr-sms-1',
      });

      expect(logSpy).toHaveBeenCalledTimes(1);
      const loggedPayload = String(logSpy.mock.calls[0]?.[0] ?? '');
      expect(loggedPayload).toContain('+15551234567');
      expect(loggedPayload).toContain('Order #123 shipped');
      expect(loggedPayload).toContain('corr-sms-1');

      logSpy.mockRestore();
    });
  });

  describe('HttpUserContactAdapter', () => {
    const originalFetch = global.fetch;
    let fetchMock: jest.Mock;
    let redisStateMock: jest.Mocked<
      Pick<RedisStateAdapter, 'getCachedContact' | 'setCachedContact'>
    >;
    let consulServiceMock: jest.Mocked<Pick<ConsulService, 'resolveServiceUrl'>>;
    let adapter: HttpUserContactAdapter;

    beforeEach(() => {
      fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      redisStateMock = {
        getCachedContact: jest.fn(),
        setCachedContact: jest.fn().mockResolvedValue(undefined),
      };

      consulServiceMock = {
        resolveServiceUrl: jest.fn().mockResolvedValue('http://user-svc:3001'),
      };

      adapter = new HttpUserContactAdapter(
        buildTestConfig(),
        redisStateMock as unknown as RedisStateAdapter,
        consulServiceMock as unknown as ConsulService,
      );
    });

    afterEach(() => {
      adapter.onApplicationShutdown();
      global.fetch = originalFetch;
    });

    it('returns cached contact on cache hit without calling Consul or HTTP', async () => {
      const cached: UserContact = {
        userId: 'user-1',
        email: 'cached@example.com',
        firstName: 'Alice',
        lastName: 'Smith',
        phone: '+15550001111',
      };
      redisStateMock.getCachedContact.mockResolvedValue(cached);

      const result = await adapter.resolveContact('user-1', 'corr-1');

      expect(result).toEqual(cached);
      expect(consulServiceMock.resolveServiceUrl).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(redisStateMock.setCachedContact).not.toHaveBeenCalled();
    });

    it('fetches contact via Consul on cache miss and caches it in Redis', async () => {
      redisStateMock.getCachedContact.mockResolvedValue(null);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: jest.fn().mockResolvedValue({
          id: 'user-2',
          email: 'bob@example.com',
          firstName: 'Bob',
          lastName: 'Jones',
          phone: null,
        }),
      });

      const result = await adapter.resolveContact('user-2', 'corr-2');

      expect(consulServiceMock.resolveServiceUrl).toHaveBeenCalledWith(
        'user-service',
        'http://localhost:3001',
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'http://user-svc:3001/api/v1/users/internal/user-2',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Accept: 'application/json',
            'x-correlation-id': 'corr-2',
          }),
        }),
      );

      const expected: UserContact = {
        userId: 'user-2',
        email: 'bob@example.com',
        firstName: 'Bob',
        lastName: 'Jones',
        phone: null,
      };
      expect(result).toEqual(expected);
      expect(redisStateMock.setCachedContact).toHaveBeenCalledWith(expected);
    });

    it('returns null when user-service responds with 404', async () => {
      redisStateMock.getCachedContact.mockResolvedValue(null);
      fetchMock.mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });

      const result = await adapter.resolveContact('missing-user');

      expect(result).toBeNull();
      expect(redisStateMock.setCachedContact).not.toHaveBeenCalled();
    });

    it('logs a warning and returns null when user-service is unreachable', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      redisStateMock.getCachedContact.mockResolvedValue(null);
      fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

      const result = await adapter.resolveContact('user-3');

      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      expect(redisStateMock.setCachedContact).not.toHaveBeenCalled();

      warnSpy.mockRestore();
    });
  });
});
