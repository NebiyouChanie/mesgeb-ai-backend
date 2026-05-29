import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ORG_OPTIONAL_KEY } from './org-optional.decorator';

/**
 * Global guard that hard-blocks any request without an active organization.
 *
 * Adopts murr's pattern: if orgId is missing and the route is NOT marked
 * @OrgOptional(), return 403 immediately. This prevents any "unscoped"
 * data from being created or queried.
 *
 * Exempt by default (no auth at all): /health, /status — these are excluded
 * from AuthMiddleware in AppModule, so this guard never sees them.
 */
@Injectable()
export class OrgRequiredGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isOptional = this.reflector.getAllAndOverride<boolean>(
      ORG_OPTIONAL_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (isOptional) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const auth = req.auth;

    if (!auth?.orgId) {
      throw new ForbiddenException(
        'An active organization is required. Please select an organization.',
      );
    }

    return true;
  }
}
