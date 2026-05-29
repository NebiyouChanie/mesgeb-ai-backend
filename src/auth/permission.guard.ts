import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY, PermissionMeta } from './require-permission.decorator';
import { getPermissionsForRole } from './role-permissions';

/**
 * Global guard that enforces @RequirePermission() decorators.
 *
 * Routes without @RequirePermission() pass through (no restriction).
 * Runs after OrgRequiredGuard — orgRole is guaranteed to be present.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const meta = this.reflector.getAllAndOverride<PermissionMeta | undefined>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!meta) return true;

    const req = context.switchToHttp().getRequest();
    const orgRole: string = req.auth?.orgRole ?? 'viewer';
    const userPermissions = getPermissionsForRole(orgRole);

    const hasPermission =
      meta.mode === 'OR'
        ? meta.permissions.some((p) => userPermissions.has(p))
        : meta.permissions.every((p) => userPermissions.has(p));

    if (!hasPermission) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
