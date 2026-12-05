import { ServiceUnavailableException } from '@nestjs/common';
import { CircuitBreakerService } from './circuit-breaker.service';

describe('CircuitBreakerService', () => {
  let service: CircuitBreakerService;

  beforeEach(() => {
    service = new CircuitBreakerService();
  });

  afterEach(() => {
    service.onApplicationShutdown();
  });

  it('executes a healthy action and returns its result', async () => {
    const result = await service.execute('user-service', async () => ({ ok: true }));
    expect(result).toEqual({ ok: true });
  });

  it('opens the circuit after repeated failures and throws ServiceUnavailableException', async () => {
    const fastOptions = {
      timeout: 500,
      errorThresholdPercentage: 50,
      resetTimeout: 5_000,
      volumeThreshold: 3,
    };

    for (let i = 0; i < 3; i += 1) {
      await expect(
        service.execute(
          'order-service',
          async () => {
            throw new Error('Downstream 500');
          },
          fastOptions,
        ),
      ).rejects.toThrow('Downstream 500');
    }

    // Circuit is now open; subsequent call should short-circuit with 503.
    const action = jest.fn(async () => 'should-not-run');
    await expect(service.execute('order-service', action, fastOptions)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(action).not.toHaveBeenCalled();
  });

  it('throws ServiceUnavailableException when an action times out', async () => {
    const slowAction = (): Promise<string> =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('late'), 200);
        timer.unref();
      });

    await expect(
      service.execute('payment-service', slowAction, {
        timeout: 30,
        volumeThreshold: 10,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('isolates circuit breakers per downstream service', async () => {
    const fastOptions = {
      timeout: 500,
      errorThresholdPercentage: 50,
      resetTimeout: 5_000,
      volumeThreshold: 2,
    };

    for (let i = 0; i < 2; i += 1) {
      await expect(
        service.execute(
          'failing-service',
          async () => {
            throw new Error('boom');
          },
          fastOptions,
        ),
      ).rejects.toThrow('boom');
    }

    await expect(
      service.execute('failing-service', async () => 'blocked', fastOptions),
    ).rejects.toThrow(ServiceUnavailableException);

    const healthyResult = await service.execute('healthy-service', async () => 'still-up');
    expect(healthyResult).toBe('still-up');
  });
});
