import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { USER_ROLES } from '@ecommerce/contracts';
import type { AuthenticatedRequest } from './authenticated-request.type';
import { RolesGuard } from './roles.guard';

function createMockExecutionContext(request: Partial<AuthenticatedRequest>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getHandler: () => (() => undefined),
    getClass: () => class TestController {},
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  let reflector: jest.Mocked<Reflector>;
  let guard: RolesGuard;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as jest.Mocked<Reflector>;

    guard = new RolesGuard(reflector);
  });

  it('allows access when no roles are required by metadata or route', () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/cart',
      user: {
        userId: 'user-1',
        email: 'customer@example.com',
        role: USER_ROLES.CUSTOMER,
      },
    };

    expect(guard.canActivate(createMockExecutionContext(req))).toBe(true);
  });

  it('allows ADMIN user on admin-only route (POST /api/v1/products)', () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'POST',
      path: '/api/v1/products',
      user: {
        userId: 'admin-1',
        email: 'admin@example.com',
        role: USER_ROLES.ADMIN,
      },
    };

    expect(guard.canActivate(createMockExecutionContext(req))).toBe(true);
  });

  it('throws ForbiddenException for CUSTOMER user on admin-only route (POST /api/v1/products)', () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'POST',
      path: '/api/v1/products',
      user: {
        userId: 'user-1',
        email: 'customer@example.com',
        role: USER_ROLES.CUSTOMER,
      },
    };

    expect(() => guard.canActivate(createMockExecutionContext(req))).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException for CUSTOMER on PATCH /api/v1/orders/:id/status', () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'PATCH',
      path: '/api/v1/orders/ord-123/status',
      user: {
        userId: 'user-1',
        email: 'customer@example.com',
        role: USER_ROLES.CUSTOMER,
      },
    };

    expect(() => guard.canActivate(createMockExecutionContext(req))).toThrow(ForbiddenException);
  });

  it('enforces @Roles() decorator metadata when present', () => {
    reflector.getAllAndOverride.mockReturnValue([USER_ROLES.ADMIN]);

    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/users',
      user: {
        userId: 'user-1',
        email: 'customer@example.com',
        role: USER_ROLES.CUSTOMER,
      },
    };

    expect(() => guard.canActivate(createMockExecutionContext(req))).toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when req.user is missing on a role-protected route', () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'DELETE',
      path: '/api/v1/categories/cat-1',
    };

    expect(() => guard.canActivate(createMockExecutionContext(req))).toThrow(ForbiddenException);
  });
});
