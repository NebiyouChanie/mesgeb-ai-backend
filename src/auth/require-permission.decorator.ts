import { SetMetadata } from '@nestjs/common';
import { Permission } from './permissions';

export const PERMISSIONS_KEY = 'requiredPermissions';

export interface PermissionMeta {
  permissions: Permission[];
  mode: 'AND' | 'OR';
}

/**
 * Marks a route or controller as requiring specific permissions.
 *
 * @example
 *   @RequirePermission(Permission.DELETE)
 *   @RequirePermission(Permission.VIEW, Permission.UPLOAD, { mode: 'OR' })
 */
export function RequirePermission(...args: Array<Permission | { mode: 'AND' | 'OR' }>) {
  const options = args.find((a): a is { mode: 'AND' | 'OR' } => typeof a === 'object');
  const permissions = args.filter((a): a is Permission => typeof a === 'string');

  const meta: PermissionMeta = {
    permissions,
    mode: options?.mode ?? 'AND',
  };

  return SetMetadata(PERMISSIONS_KEY, meta);
}
