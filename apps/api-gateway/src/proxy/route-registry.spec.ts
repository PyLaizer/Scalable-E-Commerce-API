import { USER_ROLES } from '@ecommerce/contracts';
import {
  getRequiredRolesForRoute,
  isPublicRoute,
  resolveRoute,
} from './route-registry';

describe('route-registry', () => {
  describe('resolveRoute', () => {
    it.each([
      ['POST', '/api/v1/auth/login', 'user-service'],
      ['GET', '/api/v1/users/me', 'user-service'],
      ['GET', '/api/v1/products', 'product-catalog-service'],
      ['GET', '/api/v1/products/123', 'product-catalog-service'],
      ['POST', '/api/v1/categories', 'product-catalog-service'],
      ['GET', '/api/v1/cart', 'shopping-cart-service'],
      ['POST', '/api/v1/cart/items', 'shopping-cart-service'],
      ['POST', '/api/v1/orders', 'order-service'],
      ['PATCH', '/api/v1/orders/ord-1/status', 'order-service'],
      ['POST', '/api/v1/payments/webhook', 'payment-service'],
    ])('resolves %s %s to %s', (method, path, expectedService) => {
      const match = resolveRoute(method, path);
      expect(match?.serviceName).toBe(expectedService);
    });

    it('returns null for unknown paths', () => {
      expect(resolveRoute('GET', '/api/v1/unknown')).toBeNull();
      expect(resolveRoute('GET', '/api/v1/products-extra')).toBeNull();
    });
  });

  describe('isPublicRoute', () => {
    it.each([
      ['POST', '/api/v1/auth/register'],
      ['POST', '/api/v1/auth/login'],
      ['POST', '/api/v1/auth/refresh'],
      ['GET', '/api/v1/products'],
      ['GET', '/api/v1/products/prod-42'],
      ['GET', '/api/v1/categories'],
      ['GET', '/api/v1/categories/cat-7'],
      ['POST', '/api/v1/payments/webhook'],
    ])('marks %s %s as public', (method, path) => {
      expect(isPublicRoute(method, path)).toBe(true);
    });

    it.each([
      ['POST', '/api/v1/auth/logout'],
      ['GET', '/api/v1/users/me'],
      ['POST', '/api/v1/products'],
      ['DELETE', '/api/v1/categories/cat-7'],
      ['GET', '/api/v1/cart'],
      ['GET', '/api/v1/orders'],
      ['POST', '/api/v1/payments/intent'],
    ])('marks %s %s as protected', (method, path) => {
      expect(isPublicRoute(method, path)).toBe(false);
    });
  });

  describe('getRequiredRolesForRoute', () => {
    it.each([
      ['POST', '/api/v1/products'],
      ['PUT', '/api/v1/products/123'],
      ['PATCH', '/api/v1/products/123'],
      ['DELETE', '/api/v1/products/123'],
      ['POST', '/api/v1/categories'],
      ['PATCH', '/api/v1/categories/cat-1'],
      ['DELETE', '/api/v1/categories/cat-1'],
      ['PATCH', '/api/v1/orders/ord-99/status'],
    ])('requires ADMIN for %s %s', (method, path) => {
      expect(getRequiredRolesForRoute(method, path)).toEqual([USER_ROLES.ADMIN]);
    });

    it.each([
      ['GET', '/api/v1/products'],
      ['GET', '/api/v1/orders'],
      ['POST', '/api/v1/orders'],
      ['PATCH', '/api/v1/orders/ord-99'],
      ['GET', '/api/v1/cart'],
    ])('requires no specific role for %s %s', (method, path) => {
      expect(getRequiredRolesForRoute(method, path)).toEqual([]);
    });
  });
});
