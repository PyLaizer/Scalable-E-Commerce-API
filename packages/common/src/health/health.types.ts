export type HealthStatus = 'ok' | 'degraded' | 'error';

export interface DependencyHealth {
  status: HealthStatus;
  latencyMs?: number;
  message?: string;
}

export interface HealthCheckResponse {
  status: HealthStatus;
  service: string;
  timestamp: string;
  uptime: number;
  dependencies?: Record<string, DependencyHealth>;
}
