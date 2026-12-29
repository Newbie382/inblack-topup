import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import nodemailer from 'nodemailer';
import { pool } from '../lib/db';
import { redis } from '../lib/redis';
import { AppError } from '../lib/errors';
import bcrypt from 'bcryptjs';

export const authRouter = Router();

const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'mailpit',
  port: Number(process.env.SMTP_PORT || 1025),
  secure: false,
});

function setSessionCookie(res: Response, sid: string, csrf: string): void {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie('inblack_sid', sid, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  });
  res.cookie('inblack_csrf', csrf, {
    httpOnly: false, // ให้ Frontend อ่านไปส่งใน header X-CSRF-Token
    secure: isProd,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  });
}

// 1. POST /api/v1/auth/otp/request
authRouter.post('/otp/request', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email.includes('@')) {
      throw new AppError(400, 'INVALID_EMAIL', 'Invalid Email', 'Please provide a valid email');
    }

    const lockKey = `otp:lock:${email}`;
    const lockTtl = await redis.ttl(lockKey);
    if (lockTtl > 0) {
      throw new AppError(429, 'OTP_LOCKED', 'Too Many Attempts', 'Account temporarily locked', {
        'Retry-After': String(lockTtl),
      });
    }

    const code = String(crypto.randomInt(100000, 1000000)); // 6 หลัก
    await redis.set(`otp:code:${email}`, code, 'EX', 300);  // หมดอายุ 5 นาที
    await redis.del(`otp:fails:${email}`);

    await mailer.sendMail({
      from: 'no-reply@inblackm.local',
      to: email,
      subject: 'InBlackM Verification Code (OTP)',
      text: `Your OTP code is ${code}. It expires in 5 minutes.`,
    });

    res.json({ sent: true, expires_in_seconds: 300 });
  } catch (err) {
    next(err);
  }
});

// 2. POST /api/v1/auth/otp/verify
authRouter.post('/otp/verify', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();

    const lockKey = `otp:lock:${email}`;
    const lockTtl = await redis.ttl(lockKey);
    if (lockTtl > 0) {
      throw new AppError(429, 'OTP_LOCKED', 'OTP Locked', 'Too many failed attempts. Try again later.', {
        'Retry-After': String(lockTtl),
      });
    }

    const stored = await redis.get(`otp:code:${email}`);
    if (!stored || stored !== code) {
      const fails = await redis.incr(`otp:fails:${email}`);
      if (fails === 1) await redis.expire(`otp:fails:${email}`, 900);
      if (fails >= 5) {
        await redis.set(lockKey, '1', 'EX', 900); // ผิด 5 ครั้ง ล็อก 15 นาที
        await redis.del(`otp:code:${email}`);
        throw new AppError(429, 'OTP_LOCKED', 'OTP Locked', 'Locked for 15 minutes due to 5 failed attempts', {
          'Retry-After': '900',
        });
      }
      throw new AppError(401, 'INVALID_OTP', 'Invalid OTP', 'Invalid or expired OTP code');
    }

    // ใช้ซ้ำไม่ได้: ลบทิ้งทันทีเมื่อถูก
    await redis.del(`otp:code:${email}`, `otp:fails:${email}`);

    const sid = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(24).toString('hex');
    await redis.set(`session:${sid}`, JSON.stringify({ type: 'customer', email, csrf }), 'EX', 86400);
    setSessionCookie(res, sid, csrf);

    res.json({ authenticated: true, email, csrf_token: csrf });
  } catch (err) {
    next(err);
  }
});

// 3. POST /api/v1/auth/admin/login
authRouter.post('/admin/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    const r = await pool.query(`SELECT email, password_hash, role FROM admin_users WHERE LOWER(email) = $1`, [email]);
    const admin = r.rows[0];
    if (!admin) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid Credentials', 'Email or password is incorrect');

    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid Credentials', 'Email or password is incorrect');
    }

    const sid = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(24).toString('hex');
    await redis.set(
      `session:${sid}`,
      JSON.stringify({ type: 'admin', email: admin.email, role: admin.role, csrf }),
      'EX',
      86400
    );
    setSessionCookie(res, sid, csrf);

    res.json({ authenticated: true, email: admin.email, role: admin.role, csrf_token: csrf });
  } catch (err) {
    next(err);
  }
});

// 4. POST /api/v1/auth/logout
authRouter.post('/logout', async (req: Request, res: Response) => {
  const sid = req.cookies?.inblack_sid;
  if (sid) await redis.del(`session:${sid}`);
  res.clearCookie('inblack_sid');
  res.clearCookie('inblack_csrf');
  res.json({ logged_out: true });
});