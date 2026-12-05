import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import {
  CONSUL_MODULE_OPTIONS,
  type ConsulModuleOptions,
  type ConsulServiceRegistration,
  type ServiceInstance,
} from './consul.types';

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_HEALTH_CHECK_INTERVAL = '10s';
const DEFAULT_DEREGISTER_CRITICAL_AFTER = '1m';

interface ConsulCheckPayload {
  HTTP: string;
  Interval: string;
  DeregisterCriticalServiceAfter: string;
}

interface ConsulRegistrationPayload {
  ID: string;
  Name: string;
  Address: string;
  Port: number;
  Tags?: string[];
  Check?: ConsulCheckPayload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseHealthEntry(entry: unknown): ServiceInstance | null {
  if (!isRecord(entry)) {
    return null;
  }

  const serviceRecord = entry['Service'];
  const nodeRecord = entry['Node'];

  if (!isRecord(serviceRecord)) {
    return null;
  }

  const id = typeof serviceRecord['ID'] === 'string' ? serviceRecord['ID'] : '';
  const service =
    typeof serviceRecord['Service'] === 'string' ? serviceRecord['Service'] : '';
  const serviceAddress =
    typeof serviceRecord['Address'] === 'string' ? serviceRecord['Address'] : '';
  const nodeAddress =
    isRecord(nodeRecord) && typeof nodeRecord['Address'] === 'string'
      ? nodeRecord['Address']
      : '';
  const address = serviceAddress || nodeAddress;
  const port = serviceRecord['Port'];

  if (!id || !service || !address || typeof port !== 'number' || !Number.isFinite(port)) {
    return null;
  }

  return {
    id,
    service,
    address,
    port,
    url: `http://${address}:${port}`,
  };
}

@Injectable()
export class ConsulService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ConsulService.name);
  private readonly baseUrl: string;
  private readonly roundRobinCounters = new Map<string, number>();

  constructor(
    @Inject(CONSUL_MODULE_OPTIONS)
    private readonly options: ConsulModuleOptions,
  ) {
    const protocol = options.protocol ?? 'http';
    this.baseUrl = `${protocol}://${options.host}:${options.port}`;
  }

  async onModuleInit(): Promise<void> {
    if (!this.options.service) {
      return;
    }

    try {
      await this.registerService(this.options.service);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to register service "${this.options.service.name}" with Consul at ${this.baseUrl}: ${message}`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.options.service) {
      return;
    }

    try {
      await this.deregisterService(this.options.service.id);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to deregister service "${this.options.service.id}" from Consul at ${this.baseUrl}: ${message}`,
      );
    }
  }

  async registerService(reg: ConsulServiceRegistration): Promise<void> {
    const payload: ConsulRegistrationPayload = {
      ID: reg.id,
      Name: reg.name,
      Address: reg.address,
      Port: reg.port,
      ...(reg.tags ? { Tags: reg.tags } : {}),
      ...(reg.healthCheckUrl
        ? {
            Check: {
              HTTP: reg.healthCheckUrl,
              Interval: reg.healthCheckInterval ?? DEFAULT_HEALTH_CHECK_INTERVAL,
              DeregisterCriticalServiceAfter:
                reg.deregisterCriticalServiceAfter ?? DEFAULT_DEREGISTER_CRITICAL_AFTER,
            },
          }
        : {}),
    };

    const response = await fetch(`${this.baseUrl}/v1/agent/service/register`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(
        `Consul registerService failed with status ${response.status} ${response.statusText}`,
      );
    }
  }

  async deregisterService(serviceId: string): Promise<void> {
    const response = await fetch(
      `${this.baseUrl}/v1/agent/service/deregister/${encodeURIComponent(serviceId)}`,
      {
        method: 'PUT',
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Consul deregisterService failed with status ${response.status} ${response.statusText}`,
      );
    }
  }

  async discoverServiceInstances(serviceName: string): Promise<ServiceInstance[]> {
    const response = await fetch(
      `${this.baseUrl}/v1/health/service/${encodeURIComponent(serviceName)}?passing=true`,
      {
        method: 'GET',
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Consul discoverServiceInstances failed with status ${response.status} ${response.statusText}`,
      );
    }

    const rawData: unknown = await response.json();
    if (!Array.isArray(rawData)) {
      return [];
    }

    const instances: ServiceInstance[] = [];
    for (const entry of rawData) {
      const parsed = parseHealthEntry(entry);
      if (parsed) {
        instances.push(parsed);
      }
    }

    return instances;
  }

  async resolveServiceUrl(serviceName: string, fallbackUrl?: string): Promise<string> {
    try {
      const instances = await this.discoverServiceInstances(serviceName);
      if (instances.length > 0) {
        const currentIndex = this.roundRobinCounters.get(serviceName) ?? 0;
        const selected = instances[currentIndex % instances.length];
        this.roundRobinCounters.set(serviceName, (currentIndex + 1) % instances.length);
        return selected.url;
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Consul discovery failed for service "${serviceName}": ${message}`,
      );
    }

    if (fallbackUrl) {
      this.logger.debug(
        `Using fallback URL "${fallbackUrl}" for service "${serviceName}"`,
      );
      return fallbackUrl;
    }

    throw new Error(`No healthy instances available for service "${serviceName}"`);
  }

  async checkHealth(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/v1/status/leader`, {
        method: 'GET',
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });

      if (!response.ok) {
        return false;
      }

      const raw = (await response.text()).trim();
      const unquoted =
        raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).trim() : raw;

      return unquoted.length > 0;
    } catch {
      return false;
    }
  }
}
