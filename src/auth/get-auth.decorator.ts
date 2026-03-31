import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthInfo } from './auth.types';

// Controllers use @GetAuth() to receive AuthInfo.
// They never import anything from @clerk/backend or parse JWT payloads.
export const GetAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthInfo => {
    const request = ctx.switchToHttp().getRequest();
    const auth = (request as any).auth;

    if (!auth || !auth.userId) {
      throw new UnauthorizedException('User authorization is missing.');
    }

    return auth;
  },
);
