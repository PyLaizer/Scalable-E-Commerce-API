import { USER_ROLES, type UserRole } from '@ecommerce/contracts';
import type { DownstreamServiceName } from '../config/gateway.config';

export const USER_CONTEXT_HEADERS = {
  USER_ID: 'x-user-id',
  USER_EMAIL: 'x-user-email',
  USER_ROLE: 'x-user-role',
} as const;

export interface RouteMatch {
  serviceName: DownstreamServiceName;
  prefix: string;
}

interface RoutePrefixEntry {
  prefix: string;
  serviceName: DownstreamServiceName;
}

const ROUTE_TABLE: readonly RoutePrefixEntry[] = [
  { prefix: '/api/v1/auth', serviceName: 'user-service' },
  { prefix: '/api/v1/users', serviceName: 'user-service' },
  { prefix: '/api/v1/products', serviceName: 'product-catalog-service' },
  { prefix: '/api/v1/categories', serviceName: 'product-catalog-service' },
  { prefix: '/api/v1/cart', serviceName: 'shopping-cart-service' },
  { prefix: '/api/v1/orders', serviceName: 'order-service' },
  { prefix: '/api/v1/payments', serviceName: 'payment-service' },
];

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function normalizePath(rawPath: string): string {
  const withoutQuery = rawPath.split('?')[0] ?? rawPath;
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function resolveRoute(_method: string, path: string): RouteMatch | null {
  const normalized = normalizePath(path);

  // Never proxy internal service-to-service endpoints through the public API Gateway.
  if (normalized.includes('/internal/') || normalized.endsWith('/internal')) {
    return null;
  }

  for (const entry of ROUTE_TABLE) {
    if (matchesPrefix(normalized, entry.prefix)) {
      return {
        serviceName: entry.serviceName,
        prefix: entry.prefix,
      };
    }
  }

  return null;
}

export function isPublicRoute(method: string, path: string): boolean {
  const upperMethod = method.toUpperCase();
  const normalized = normalizePath(path);

  if (upperMethod === 'POST') {
    if (
      normalized === '/api/v1/auth/register' ||
      normalized === '/api/v1/auth/login' ||
      normalized === '/api/v1/auth/refresh' ||
      normalized === '/api/v1/auth/verify-email' ||
      normalized === '/api/v1/payments/webhook'
    ) {
      return true;
    }
  }

  if (upperMethod === 'GET') {
    if (
      (matchesPrefix(normalized, '/api/v1/products') ||
        matchesPrefix(normalized, '/api/v1/categories')) &&
      !normalized.includes('/admin/') &&
      !normalized.endsWith('/admin')
    ) {
      return true;
    }
  }

  return false;
}

const ORDER_STATUS_PATCH_REGEX = /^\/api\/v1\/orders\/[^/]+\/status$/;
const PAYMENT_REFUND_POST_REGEX = /^\/api\/v1\/payments\/[^/]+\/refund$/;

export function getRequiredRolesForRoute(method: string, path: string): UserRole[] {
  const upperMethod = method.toUpperCase();
  const normalized = normalizePath(path);

  if (
    MUTATING_METHODS.has(upperMethod) &&
    (matchesPrefix(normalized, '/api/v1/products') ||
      matchesPrefix(normalized, '/api/v1/categories'))
  ) {
    return [USER_ROLES.ADMIN];
  }

  if (
    upperMethod === 'GET' &&
    (normalized === '/api/v1/products/admin/all' ||
      normalized === '/api/v1/categories/admin/all')
  ) {
    return [USER_ROLES.ADMIN];
  }

  if (upperMethod === 'PATCH' && ORDER_STATUS_PATCH_REGEX.test(normalized)) {
    return [USER_ROLES.ADMIN];
  }

  if (upperMethod === 'POST' && PAYMENT_REFUND_POST_REGEX.test(normalized)) {
    return [USER_ROLES.ADMIN];
  }

  return [];
}
