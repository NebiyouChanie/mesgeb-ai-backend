import { Permission } from './permissions';

/**
 * Static role → permission map.
 *
 * Clerk JWT sends orgRole as "org:admin", "org:member", etc.
 * We normalize by stripping the "org:" prefix before lookup.
 */
const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  admin: [
    Permission.VIEW,
    Permission.UPLOAD,
    Permission.DELETE,
    Permission.MANAGE_HITL,
    Permission.MANAGE_ORG,
  ],
  member: [
    Permission.VIEW,
    Permission.UPLOAD,
  ],
  viewer: [
    Permission.VIEW,
  ],
};

/**
 * Returns the permission set for a given Clerk org role.
 * Handles both "org:admin" (Clerk format) and "admin" (plain).
 * Unknown roles get viewer-level access.
 */
export function getPermissionsForRole(orgRole: string): Set<Permission> {
  const normalized = orgRole.replace(/^org:/, '');
  return new Set(ROLE_PERMISSIONS[normalized] ?? ROLE_PERMISSIONS.viewer);
}
