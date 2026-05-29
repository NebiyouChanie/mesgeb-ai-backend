import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

/**
 * Guard that restricts access to users with `role: 'system_admin'`
 * in their Clerk public_metadata.
 *
 * Use with @UseGuards(SystemAdminGuard) on controllers/routes.
 */
@Injectable()
export class SystemAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    if (req.auth?.role !== 'system_admin') {
      throw new ForbiddenException('System admin access required');
    }
    return true;
  }
}
