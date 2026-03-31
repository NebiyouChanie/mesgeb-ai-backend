import { Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { verifyToken } from '@clerk/backend';
import { NextFunction, Request, Response } from 'express';
import { AuthInfo } from './auth.types';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  async use(req: Request, _: Response, next: NextFunction): Promise<void> {
    const token = req.headers.authorization?.split(' ')[1];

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
      };

      (req as any).auth = auth;
      next();
    } catch {
      next(new UnauthorizedException('Invalid or expired token'));
    }
  }
}
