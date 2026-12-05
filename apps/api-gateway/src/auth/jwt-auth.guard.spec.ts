import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { USER_ROLES } from '@ecommerce/contracts';
import { loadGatewayConfig } from '../config/gateway.config';
import { USER_CONTEXT_HEADERS } from '../proxy/route-registry';
import type { AuthenticatedRequest } from './authenticated-request.type';
import { JwtAuthGuard } from './jwt-auth.guard';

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

describe('JwtAuthGuard', () => {
  const config = loadGatewayConfig({
    JWT_ACCESS_SECRET: 'test-access-secret-minimum-32-chars!!',
  });

  let reflector: jest.Mocked<Reflector>;
  let jwtService: jest.Mocked<JwtService>;
  let guard: JwtAuthGuard;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(false),
    } as unknown as jest.Mocked<Reflector>;

    jwtService = {
      verifyAsync: jest.fn(),
    } as unknown as jest.Mocked<JwtService>;

    guard = new JwtAuthGuard(reflector, jwtService, config);
  });

  it('always strips client-supplied x-user-* headers even on public routes', async () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/products',
      headers: {
        [USER_CONTEXT_HEADERS.USER_ID]: 'spoofed-id',
        [USER_CONTEXT_HEADERS.USER_EMAIL]: 'spoofed@example.com',
        [USER_CONTEXT_HEADERS.USER_ROLE]: 'ADMIN',
      },
    };

    const allowed = await guard.canActivate(createMockExecutionContext(req));

    expect(allowed).toBe(true);
    expect(req.headers?.[USER_CONTEXT_HEADERS.USER_ID]).toBeUndefined();
    expect(req.headers?.[USER_CONTEXT_HEADERS.USER_EMAIL]).toBeUndefined();
    expect(req.headers?.[USER_CONTEXT_HEADERS.USER_ROLE]).toBeUndefined();
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('allows requests when @Public() metadata is present', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/health',
      headers: {},
    };

    const allowed = await guard.canActivate(createMockExecutionContext(req));
    expect(allowed).toBe(true);
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException when Authorization header is missing on protected route', async () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/orders',
      headers: {},
    };

    await expect(guard.canActivate(createMockExecutionContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when Authorization scheme is not Bearer', async () => {
    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/orders',
      headers: {
        authorization: 'Basic dXNlcjpwYXNz',
      },
    };

    await expect(guard.canActivate(createMockExecutionContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('attaches authenticated user when Bearer token is valid', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'user-123',
      email: 'alice@example.com',
      role: USER_ROLES.CUSTOMER,
    });

    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/orders',
      headers: {
        authorization: 'Bearer valid.jwt.token',
      },
    };

    const allowed = await guard.canActivate(createMockExecutionContext(req));

    expect(allowed).toBe(true);
    expect(jwtService.verifyAsync).toHaveBeenCalledWith('valid.jwt.token', {
      secret: config.jwtAccessSecret,
    });
    expect(req.user).toEqual({
      userId: 'user-123',
      email: 'alice@example.com',
      role: USER_ROLES.CUSTOMER,
    });
  });

  it('throws UnauthorizedException when token verification fails', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('jwt expired'));

    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/cart',
      headers: {
        authorization: 'Bearer expired.jwt.token',
      },
    };

    await expect(guard.canActivate(createMockExecutionContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when token payload has invalid role or missing fields', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'user-123',
      email: 'alice@example.com',
      role: 'SUPERUSER',
    });

    const req: Partial<AuthenticatedRequest> = {
      method: 'GET',
      path: '/api/v1/cart',
      headers: {
        authorization: 'Bearer malformed.payload.token',
      },
    };

    await expect(guard.canActivate(createMockExecutionContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
