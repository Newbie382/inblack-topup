import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { redis } from '../lib/redis';
import { AppError } from '../lib/errors';

interface AuthRequest extends Request {
  user?: { email: string };
  admin?: { email: string; role: string };
  csrfToken?: string;
}

const SYSTEM_PROBE_PATHS = new Set(['/healthz', '/readyz', '/metrics']);

const CSRF_EXEMPT_EXACT_PATHS = new Set([
  '/api/v1/auth/otp/request',
  '/api/v1/auth/otp/verify',
  '/api/v1/auth/admin/login',
  '/api/v1/orders/track',
  '/api/v1/_test/reset',
]);

export async function sessionMiddleware(req: AuthRequest, _res: Response, next: NextFunction): Promise<void> {
  // ข้าม health/readiness/metrics เพื่อไม่ให้ Redis down ไปพ่น 500 ตัดหน้า /readyz (503)
  if (SYSTEM_PROBE_PATHS.has(req.path)) {
    next();
    return;
  }

  try {
    const sid = req.cookies?.inblack_sid;
    if (typeof sid === 'string' && sid.length > 0) {
      const raw = await redis.get(`session:${sid}`);
      if (raw) {
        const session = JSON.parse(raw) as {
          type: 'customer' | 'admin';
          email: string;
          role?: string;
          csrf: string;
        };
        if (session.type === 'admin' && session.role) {
          req.admin = { email: session.email, role: session.role };
        } else if (session.type === 'customer') {
          req.user = { email: session.email };
        }
        req.csrfToken = session.csrf;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

// ป้องกัน CSRF สำหรับ Request ที่เปลี่ยนข้อมูลและมี Session จาก Cookie ที่ยังมีผลอยู่จริง
export function csrfMiddleware(req: AuthRequest, _res: Response, next: NextFunction): void {
  const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  const isAuthenticatedByCookie = Boolean(req.user || req.admin);
  const exempt =
    req.path.startsWith('/api/v1/webhooks') ||
    CSRF_EXEMPT_EXACT_PATHS.has(req.path);

  if (mutating && isAuthenticatedByCookie && !exempt) {
    const expected = req.csrfToken;
    const provided = req.header('X-CSRF-Token');

    if (!expected || !provided) {
      next(new AppError(403, 'CSRF_INVALID', 'Invalid CSRF Token', 'Missing or invalid X-CSRF-Token header'));
      return;
    }

    // เทียบความยาวระดับ byte (UTF-8) ก่อน timingSafeEqual เพื่อกัน RangeError เมื่อรับ Unicode
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');

    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      next(new AppError(403, 'CSRF_INVALID', 'Invalid CSRF Token', 'Missing or invalid X-CSRF-Token header'));
      return;
    }
  }
  next();
}