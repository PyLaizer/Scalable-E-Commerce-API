import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import CircuitBreaker from 'opossum';

export interface CircuitBreakerOptions {
  timeout?: number;
  errorThresholdPercentage?: number;
  resetTimeout?: number;
  volumeThreshold?: number;
}

const DEFAULT_BREAKER_OPTIONS: Required<CircuitBreakerOptions> = {
  timeout: 10_000,
  errorThresholdPercentage: 50,
  resetTimeout: 30_000,
  volumeThreshold: 5,
};

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

type ActionRunner = () => Promise<unknown>;

@Injectable()
export class CircuitBreakerService implements OnApplicationShutdown {
  private readonly logger = new Logger(CircuitBreakerService.name);
  private readonly breakers = new Map<string, CircuitBreaker<[ActionRunner], unknown>>();

  getBreaker(
    serviceName: string,
    overrides?: CircuitBreakerOptions,
  ): CircuitBreaker<[ActionRunner], unknown> {
    const existing = this.breakers.get(serviceName);
    if (existing) {
      return existing;
    }

    const options: Required<CircuitBreakerOptions> = {
      ...DEFAULT_BREAKER_OPTIONS,
      ...overrides,
    };

    const breaker = new CircuitBreaker<[ActionRunner], unknown>(
      (action: ActionRunner) => action(),
      {
        name: serviceName,
        timeout: options.timeout,
        errorThresholdPercentage: options.errorThresholdPercentage,
        resetTimeout: options.resetTimeout,
        volumeThreshold: options.volumeThreshold,
      },
    );

    breaker.on('open', () => {
      this.logger.warn(`Circuit breaker OPEN for downstream service "${serviceName}"`);
    });
    breaker.on('halfOpen', () => {
      this.logger.log(`Circuit breaker HALF-OPEN for downstream service "${serviceName}"`);
    });
    breaker.on('close', () => {
      this.logger.log(`Circuit breaker CLOSED for downstream service "${serviceName}"`);
    });

    this.breakers.set(serviceName, breaker);
    return breaker;
  }

  async execute<T>(
    serviceName: string,
    action: () => Promise<T>,
    overrides?: CircuitBreakerOptions,
  ): Promise<T> {
    const breaker = this.getBreaker(serviceName, overrides);

    try {
      const result = await breaker.fire(action);
      return result as T;
    } catch (err) {
      const code = getErrorCode(err);
      if (code === 'EOPENBREAKER' || code === 'ETIMEDOUT') {
        throw new ServiceUnavailableException(
          `Service "${serviceName}" is temporarily unavailable`,
        );
      }
      throw err;
    }
  }

  onApplicationShutdown(): void {
    for (const breaker of this.breakers.values()) {
      breaker.shutdown();
    }
    this.breakers.clear();
  }
}
