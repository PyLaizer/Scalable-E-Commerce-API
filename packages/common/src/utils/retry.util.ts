export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter?: boolean;
  shouldRetry?: (error: unknown) => boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function calculateDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: boolean,
): number {
  const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  if (!jitter) {
    return exponentialDelay;
  }
  const halfDelay = exponentialDelay / 2;
  return Math.floor(halfDelay + Math.random() * halfDelay);
}

export async function withExponentialBackoff<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  if (options.maxAttempts < 1) {
    throw new RangeError('maxAttempts must be at least 1');
  }
  if (options.baseDelayMs < 0 || options.maxDelayMs < 0) {
    throw new RangeError('baseDelayMs and maxDelayMs must be non-negative');
  }

  const useJitter = options.jitter ?? true;
  let lastError: unknown;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error: unknown) {
      lastError = error;
      const isLastAttempt = attempt >= options.maxAttempts;
      const retryAllowed = options.shouldRetry ? options.shouldRetry(error) : true;

      if (isLastAttempt || !retryAllowed) {
        throw error;
      }

      const delayMs = calculateDelayMs(
        attempt,
        options.baseDelayMs,
        options.maxDelayMs,
        useJitter,
      );
      await sleep(delayMs);
    }
  }

  throw lastError;
}
