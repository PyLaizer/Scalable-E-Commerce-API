import type { EventEnvelope } from '@ecommerce/contracts';

export interface RabbitMqModuleOptions {
  url: string;
  serviceName: string;
  prefetch?: number;
  maxConnectAttempts?: number;
  initialRetryDelayMs?: number;
}

export const RABBITMQ_MODULE_OPTIONS = Symbol('RABBITMQ_MODULE_OPTIONS');

export type MessageHandler<T> = (envelope: EventEnvelope<T>) => Promise<void>;
