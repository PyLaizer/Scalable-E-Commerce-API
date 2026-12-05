export interface ConsulServiceRegistration {
  id: string;
  name: string;
  address: string;
  port: number;
  tags?: string[];
  healthCheckUrl?: string;
  healthCheckInterval?: string;
  deregisterCriticalServiceAfter?: string;
}

export interface ConsulModuleOptions {
  host: string;
  port: number;
  protocol?: 'http' | 'https';
  service?: ConsulServiceRegistration;
}

export interface ServiceInstance {
  id: string;
  service: string;
  address: string;
  port: number;
  url: string;
}

export const CONSUL_MODULE_OPTIONS = Symbol('CONSUL_MODULE_OPTIONS');
