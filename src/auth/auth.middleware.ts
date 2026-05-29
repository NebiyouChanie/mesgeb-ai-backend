import { Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { verifyToken } from '@clerk/backend';
import { NextFunction, Request, Response } from 'express';
import { AuthInfo } from './auth.types';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  async use(req: Request, _: Response, next: NextFunction): Promise<void> {
    // For normal requests, we expect `Authorization: Bearer <token>`.
    // Browsers cannot set custom headers for EventSource, so for the SSE
    // stream endpoint we also accept a query-string fallback: `?token=<token>`.
    const headerToken = req.headers.authorization?.split(' ')[1];
    const queryToken =
      typeof (req.query as any)?.token === 'string'
        ? (req.query as any).token
        : undefined;

    const isSseRequest =
      req.method === 'GET' &&
      typeof req.originalUrl === 'string' &&
      req.originalUrl.includes('/chat/') &&
      req.originalUrl.includes('/stream');

    const token = headerToken || (isSseRequest ? queryToken : undefined);

    if (!token) {
      return next(new UnauthorizedException('No authorization token provided'));
    }

    try {
      const payload = await verifyToken(token, {
        secretKey: process.env.CLERK_SECRET_KEY,
      });

      const auth: AuthInfo = {
        userId: payload.sub,
        role: (payload as any).public_metadata?.role ?? 'member',
        orgId: (payload as any).org_id ?? null,
        orgRole: (payload as any).org_role ?? 'member',
      };

      (req as any).auth = auth;
      next();
    } catch {
      next(new UnauthorizedException('Invalid or expired token'));
    }
  }
}
