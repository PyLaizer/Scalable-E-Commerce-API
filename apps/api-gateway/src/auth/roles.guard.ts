import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserRole } from '@ecommerce/contracts';
import { getRequiredRolesForRoute } from '../proxy/route-registry';
import type { AuthenticatedRequest } from './authenticated-request.type';
import { ROLES_KEY } from './roles.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const metadataRoles =
      this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const routeRoles = getRequiredRolesForRoute(request.method, request.path);
    const requiredRoles = Array.from(new Set<UserRole>([...metadataRoles, ...routeRoles]));

    if (requiredRoles.length === 0) {
      return true;
    }

    if (!request.user || !requiredRoles.includes(request.user.role)) {
      throw new ForbiddenException('Insufficient permissions to access this resource');
    }

    return true;
  }
}
