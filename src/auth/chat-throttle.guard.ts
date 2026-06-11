import {
  CanActivate,
  ExecutionContext,
  Injectable,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

/**
 * Simple in-memory per-user rate limiter for chat requests.
 *
 * Limits each user to a fixed number of requests within a sliding window.
 * Buckets are keyed by userId (or IP as fallback for unauthenticated edge cases).
 *
 * This is intentionally lightweight — no Redis, no extra dependencies.
 * For a multi-instance deployment, swap to a shared store.
 */
@Injectable()
export class ChatThrottleGuard implements CanActivate {
  private readonly maxRequests = 5;
  private readonly windowMs = 60_000; // 1 minute
  private readonly buckets = new Map<string, number[]>();

  constructor() {
    // Purge stale buckets every 5 minutes so inactive users don't linger forever
    setInterval(() => {
      const cutoff = Date.now() - this.windowMs;
      for (const [key, timestamps] of this.buckets) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          this.buckets.delete(key);
        }
      }
    }, 5 * 60_000).unref();
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const key = req.auth?.userId ?? req.ip ?? 'anonymous';

    const now = Date.now();
    const windowStart = now - this.windowMs;

    let timestamps = this.buckets.get(key);
    if (!timestamps) {
      timestamps = [];
      this.buckets.set(key, timestamps);
    }

    // Evict entries outside the window
    while (timestamps.length > 0 && timestamps[0] <= windowStart) {
      timestamps.shift();
    }

    if (timestamps.length >= this.maxRequests) {
      throw new HttpException(
        'Too many requests. Please wait before sending another message.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    timestamps.push(now);
    return true;
  }
}
