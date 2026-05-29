import { Injectable, Logger, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { verifyToken } from '@clerk/backend';
import { NextFunction, Request, Response } from 'express';
import { AuthInfo } from './auth.types';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuthMiddleware.name);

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

      // DEBUG: log JWT claims to verify public_metadata is included
      const p = payload as any;
      this.logger.debug(
        `JWT claims — sub: ${payload.sub}, ` +
        `public_metadata: ${JSON.stringify(p.public_metadata)}, ` +
        `metadata: ${JSON.stringify(p.metadata)}, ` +
        `org_id: ${p.org_id}, org_role: ${p.org_role}`,
      );

      const auth: AuthInfo = {
        userId: payload.sub,
        role: p.public_metadata?.role ?? p.metadata?.role ?? 'member',
        orgId: p.org_id ?? null,
        orgRole: p.org_role ?? 'member',
      };

      (req as any).auth = auth;
      next();
    } catch {
      next(new UnauthorizedException('Invalid or expired token'));
    }
  }
}
