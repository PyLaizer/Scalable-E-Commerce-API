import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { USER_ROLES, type UserRole } from '@ecommerce/contracts';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config/gateway.config';
import { isPublicRoute, USER_CONTEXT_HEADERS } from '../proxy/route-registry';
import type { AuthenticatedRequest } from './authenticated-request.type';
import { IS_PUBLIC_KEY } from './public.decorator';

interface JwtAccessPayload {
  sub?: unknown;
  email?: unknown;
  role?: unknown;
}

const VALID_ROLES = new Set<string>(Object.values(USER_ROLES));

function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && VALID_ROLES.has(value);
}

function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader;
  if (typeof raw !== 'string') {
    return null;
  }

  const [scheme, token] = raw.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
    return null;
  }

  return token;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Always strip client-supplied identity headers to prevent header spoofing.
    delete request.headers[USER_CONTEXT_HEADERS.USER_ID];
    delete request.headers[USER_CONTEXT_HEADERS.USER_EMAIL];
    delete request.headers[USER_CONTEXT_HEADERS.USER_ROLE];

    const isPublicHandler = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublicHandler || isPublicRoute(request.method, request.path)) {
      return true;
    }

    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException('Missing or malformed Authorization header');
    }

    let payload: JwtAccessPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtAccessPayload>(token, {
        secret: this.config.jwtAccessSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    if (
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      typeof payload.email !== 'string' ||
      payload.email.length === 0 ||
      !isValidRole(payload.role)
    ) {
      throw new UnauthorizedException('Invalid token payload');
    }

    request.user = {
      userId: payload.sub,
      email: payload.email,
      role: payload.role,
    };

    return true;
  }
}
