import crypto from 'crypto';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { ordersRouter } from './routes/orders';
import { webhooksRouter } from './routes/webhooks';
import { adminRouter } from './routes/admin';
import { authRouter } from './routes/auth';
import { systemRouter, httpRequestDuration } from './routes/system';
import { sessionMiddleware, csrfMiddleware } from './middleware/auth';
import { errorHandler } from './lib/errors';
import { pool } from './lib/db';
import { redis } from './lib/redis';
import { asString } from './lib/http';
import { logJson } from './lib/logger';

const app = express();

// สำคัญมาก: อ่าน X-Forwarded-For จาก Nginx เพื่อให้ req.ip เป็น IP จริงของลูกค้า (กัน Rate Limit ชนกันหมด)
app.set('trust proxy', 1);

// Security Headers ตามข้อ 8.4 (CSP ไม่มี unsafe-inline สำหรับ script, HSTS, X-Content-Type-Options, Referrer-Policy)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
    },
  },
  hsts: { maxAge: 31536000, includeSubDomains: true },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

app.use(cookieParser());
app.use(sessionMiddleware);

// แนบ request_id, เก็บ Metrics Latency และพ่น Structured JSON Access Log ทุก Request
app.use((req, res, next) => {
  const reqId = asString(req.headers['x-request-id']) || crypto.randomUUID();
  req.headers['x-request-id'] = reqId;
  res.setHeader('X-Request-Id', reqId);

  const startMs = Date.now();
  const end = httpRequestDuration.startTimer();

  res.on('finish', () => {
    const durationMs = Date.now() - startMs;
    end({ method: req.method, route: req.path, status: String(res.statusCode) });
    logJson('info', {
      service: 'api',
      event: 'http_request',
      request_id: reqId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: durationMs,
      ip: req.ip,
    });
  });
  next();
});

// สำคัญมาก: Webhook ต้องใช้ Raw Body ก่อน express.json()
app.use('/api/v1/webhooks', express.raw({ type: 'application/json' }), webhooksRouter);

// Parse JSON และ CSV สำหรับ Route อื่นทั้งหมด
app.use(express.json({ limit: '1mb' }));
app.use(express.text({ type: 'text/csv', limit: '5mb' }));
app.use(csrfMiddleware);

// Public Products API (รองรับ Cache)
app.get('/api/v1/products', async (_req, res, next) => {
  try {
    const cached = await redis.get('cache:products:all');
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=10');
      res.setHeader('X-Cache', 'HIT');
      res.type('application/json').send(cached);
      return;
    }
    const r = await pool.query(
      `SELECT sku, slug, name, price_satang, stock, max_per_order, max_per_email
       FROM products WHERE is_active = TRUE ORDER BY sku`
    );
    const data = r.rows.map((p) => ({ ...p, price_satang: Number(p.price_satang) }));
    const json = JSON.stringify(data);
    await redis.set('cache:products:all', json, 'EX', 5);
    res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=10');
    res.setHeader('X-Cache', 'MISS');
    res.type('application/json').send(json);
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/products/:slug', async (req, res, next) => {
  try {
    const slug = asString(req.params.slug);
    const r = await pool.query(
      `SELECT sku, slug, name, price_satang, stock, max_per_order, max_per_email
       FROM products WHERE slug = $1 AND is_active = TRUE`,
      [slug]
    );
    if (!r.rowCount) {
      res.status(404).type('application/problem+json').json({
        type: 'https://inblackm.local/errors/PRODUCT_NOT_FOUND',
        title: 'Product Not Found',
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        detail: `Product ${slug} not found`,
      });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=2');
    res.json({ ...r.rows[0], price_satang: Number(r.rows[0].price_satang) });
  } catch (err) {
    next(err);
  }
});

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/orders', ordersRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/', systemRouter);

app.use(errorHandler);

const port = Number(process.env.PORT || 4000);
app.listen(port, () => {
  logJson('info', { service: 'api', msg: `API server listening on port ${port}` });
});