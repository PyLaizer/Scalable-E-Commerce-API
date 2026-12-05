import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { USER_ROLES, type UserRole } from '@ecommerce/contracts';
import type { AuthenticatedRequest } from './authenticated-request.type';

const VALID_ROLES = new Set<string>(Object.values(USER_ROLES));

function readHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    const trimmed = value[0]?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

@Injectable()
export class GatewayAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const userId = readHeader(request.headers['x-user-id']);
    const email = readHeader(request.headers['x-user-email']);
    const role = readHeader(request.headers['x-user-role']);

    if (!userId || !email || !role || !VALID_ROLES.has(role)) {
      throw new UnauthorizedException(
        'Missing or invalid gateway identity headers',
      );
    }

    request.user = {
      userId,
      email,
      role: role as UserRole,
    };

    return true;
  }
}
