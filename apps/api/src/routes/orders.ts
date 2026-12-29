import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../lib/db';
import { redis, subscribeOrderEvents } from '../lib/redis';
import { AppError } from '../lib/errors';
import { asString } from '../lib/http';
import { calculateOrderPrice, PaymentMethod } from '../domain/pricing';
import { generateOrderId, isValidOrderId } from '../domain/orderId';

export const ordersRouter = Router();

const createOrderSchema = z.object({
  email: z.string().email().transform((v) => v.trim().toLowerCase()),
  game_uid: z.string().min(3).max(64),
  payment_method: z.enum(['PROMPTPAY', 'TRUEMONEY', 'CARD']),
  voucher_code: z.string().trim().toUpperCase().optional(),
  items: z.array(z.object({
    sku: z.string().min(1),
    qty: z.number().int().positive(),
  })).min(1),
});

function hashBody(body: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

function signTrackToken(orderId: string): string {
  const exp = Math.floor(Date.now() / 1000) + 1800;
  const data = `${orderId}.${exp}`;
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev_only_change_in_prod').update(data).digest('hex');
  return `${data}.${sig}`;
}

function verifyTrackToken(orderId: string, token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [oid, expStr, sig] = parts;
  if (oid !== orderId || !expStr || !sig || Number(expStr) < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev_only_change_in_prod').update(`${oid}.${expStr}`).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 1. GET /api/v1/orders (หน้า My Orders ของลูกค้าที่ Login OTP)
ordersRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = (req as Request & { user?: { email: string } }).user;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Unauthorized', 'OTP login required');
    }
    const r = await pool.query(
      `SELECT id, status, total_satang, refunded_satang, created_at, expires_at
       FROM orders
       WHERE LOWER(email) = LOWER($1)
       ORDER BY created_at DESC
       LIMIT 50`,
      [user.email]
    );
    res.json({
      items: r.rows.map((o) => ({
        ...o,
        total_satang: Number(o.total_satang),
        refunded_satang: Number(o.refunded_satang),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// 2. POST /api/v1/orders (Idempotent ทุกไบต์ + กัน Oversell + กันโค้ดเกินสิทธิ์)
ordersRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Missing Header', 'Idempotency-Key header is required');
    }

    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid Request Body', parsed.error.issues[0].message);
    }

    const data = parsed.data;
    const reqHash = hashBody(data);
    const ttlSeconds = Number(process.env.ORDER_TTL_SECONDS || 900);

    const result = await withTransaction(async (client) => {
      // Lock #1: Idempotency Key (กันยิงซ้ำ 20 ครั้งพร้อมกัน)
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`idem:${idempotencyKey}`]);

      const existingKey = await client.query<{
        request_hash: string;
        response_status: number;
        response_body: string;
      }>(
        `SELECT request_hash, response_status, response_body
         FROM idempotency_keys
         WHERE key = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [idempotencyKey]
      );

      if (existingKey.rowCount && existingKey.rowCount > 0) {
        const row = existingKey.rows[0];
        if (row.request_hash !== reqHash) {
          throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency Key Reused', 'Key already used with a different request payload');
        }
        return { status: row.response_status, bodyText: row.response_body, created: false };
      }

      // Lock #2: Email (กันซื้อเกินเพดานต่ออีเมล / ใช้โค้ดซ้ำพร้อมกัน)
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`email:${data.email}`]);

      const qtyBySku = new Map<string, number>();
      for (const item of data.items) {
        qtyBySku.set(item.sku, (qtyBySku.get(item.sku) || 0) + item.qty);
      }
      const sortedSkus = Array.from(qtyBySku.keys()).sort();

      // Lock #3: Products เรียงตาม SKU (กัน Deadlock + กัน Oversell + ตรวจ is_active)
      const prodRes = await client.query(
        `SELECT sku, name, price_satang, stock, max_per_order, max_per_email
         FROM products
         WHERE sku = ANY($1::varchar[]) AND is_active = TRUE
         ORDER BY sku ASC
         FOR UPDATE`,
        [sortedSkus]
      );

      if (prodRes.rowCount !== sortedSkus.length) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product Not Found', 'One or more SKUs do not exist or are inactive');
      }

      const pricedItems: { sku: string; name: string; priceSatang: number; qty: number }[] = [];

      for (const prod of prodRes.rows) {
        const qty = qtyBySku.get(prod.sku)!;

        if (prod.max_per_order !== null && qty > prod.max_per_order) {
          throw new AppError(409, 'PER_CUSTOMER_LIMIT', 'Order Limit Exceeded', `Maximum ${prod.max_per_order} per order for ${prod.sku}`);
        }

        if (prod.max_per_email !== null) {
          const histRes = await client.query(
            `SELECT COALESCE(SUM(oi.qty), 0)::int AS bought
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             WHERE LOWER(o.email) = LOWER($1)
               AND oi.sku = $2
               AND o.status NOT IN ('EXPIRED', 'PAYMENT_FAILED', 'FAILED', 'REFUNDED')`,
            [data.email, prod.sku]
          );
          if (histRes.rows[0].bought + qty > prod.max_per_email) {
            throw new AppError(409, 'PER_CUSTOMER_LIMIT', 'Per-Email Limit Exceeded', `Maximum ${prod.max_per_email} per email for ${prod.sku}`);
          }
        }

        if (prod.stock !== null) {
          if (prod.stock < qty) {
            throw new AppError(409, 'OUT_OF_STOCK', 'Out of Stock', `Insufficient stock for ${prod.sku}`);
          }
          await client.query(`UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE sku = $2`, [qty, prod.sku]);
        }

        pricedItems.push({
          sku: prod.sku,
          name: prod.name,
          priceSatang: Number(prod.price_satang),
          qty,
        });
      }

      // Lock #4: Voucher (ตรวจ is_active + เพดานรวม + เพดานต่ออีเมล + ยอดขั้นต่ำ)
      let voucherRow: {
        code: string;
        type: 'PERCENT' | 'FLAT';
        value: number;
        maxDiscountSatang: number | null;
        minSubtotalSatang: number;
      } | null = null;

      if (data.voucher_code) {
        const vRes = await client.query(
          `SELECT code, type, value, max_discount_satang, min_subtotal_satang, max_total_uses, used_count, max_per_email
           FROM vouchers
           WHERE code = $1 AND is_active = TRUE
           FOR UPDATE`,
          [data.voucher_code]
        );
        if (!vRes.rowCount) {
          throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Voucher Not Found', 'Invalid or inactive voucher code');
        }
        const v = vRes.rows[0];
        if (v.max_total_uses !== null && v.used_count >= v.max_total_uses) {
          throw new AppError(409, 'VOUCHER_EXHAUSTED', 'Voucher Exhausted', 'Voucher usage limit reached');
        }
        if (v.max_per_email !== null) {
          const vUsedByEmail = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM orders
             WHERE LOWER(email) = LOWER($1) AND voucher_code = $2
               AND status NOT IN ('EXPIRED', 'PAYMENT_FAILED', 'FAILED', 'REFUNDED')`,
            [data.email, v.code]
          );
          if (vUsedByEmail.rows[0].cnt >= v.max_per_email) {
            throw new AppError(409, 'PER_CUSTOMER_LIMIT', 'Voucher Limit Per Email', 'You have already used this voucher');
          }
        }

        const subtotalCheck = pricedItems.reduce((s, i) => s + i.priceSatang * i.qty, 0);
        if (subtotalCheck < Number(v.min_subtotal_satang)) {
          throw new AppError(400, 'VOUCHER_MIN_NOT_MET', 'Minimum Spend Not Met', `Minimum subtotal is ${v.min_subtotal_satang} satang`);
        }

        await client.query(`UPDATE vouchers SET used_count = used_count + 1 WHERE code = $1`, [v.code]);
        voucherRow = {
          code: v.code,
          type: v.type,
          value: v.value,
          maxDiscountSatang: v.max_discount_satang !== null ? Number(v.max_discount_satang) : null,
          minSubtotalSatang: Number(v.min_subtotal_satang),
        };
      }

      // คำนวณราคาเป็นสตางค์ด้วย BigInt (ไม่มี Float 100%)
      const price = calculateOrderPrice(pricedItems, voucherRow, data.payment_method as PaymentMethod);
      const orderId = generateOrderId();

      const orderRes = await client.query(
        `INSERT INTO orders (
           id, email, game_uid, payment_method, status,
           subtotal_satang, discount_satang, net_satang, fee_satang, total_satang, vat_satang,
           voucher_code, expires_at
         ) VALUES (
           $1, $2, $3, $4, 'PENDING_PAYMENT',
           $5, $6, $7, $8, $9, $10,
           $11, NOW() + ($12 || ' seconds')::interval
         ) RETURNING id, status, subtotal_satang, discount_satang, net_satang, fee_satang, total_satang, vat_satang, expires_at, created_at`,
        [
          orderId, data.email, data.game_uid, data.payment_method,
          price.subtotal, price.discount, price.net, price.fee, price.total, price.vat,
          voucherRow?.code || null, ttlSeconds,
        ]
      );

      for (const item of pricedItems) {
        await client.query(
          `INSERT INTO order_items (order_id, sku, product_name, unit_price_satang, qty)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderId, item.sku, item.name, item.priceSatang, item.qty]
        );
      }

      await client.query(
        `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
         VALUES ($1, NULL, 'PENDING_PAYMENT', 'customer', 'Order created')`,
        [orderId]
      );

      const row = orderRes.rows[0];
      const responseBody = {
        id: row.id,
        status: row.status,
        subtotal_satang: Number(row.subtotal_satang),
        discount_satang: Number(row.discount_satang),
        net_satang: Number(row.net_satang),
        fee_satang: Number(row.fee_satang),
        total_satang: Number(row.total_satang),
        vat_satang: Number(row.vat_satang),
        expires_at: row.expires_at,
        payment_url: `${process.env.MOCK_PAY_PUBLIC_URL || 'http://localhost:4001'}/checkout/${row.id}?amount=${row.total_satang}`,
      };
      const bodyText = JSON.stringify(responseBody);

      // เก็บเป็น Raw TEXT + UPSERT เพื่อรองรับ Key เก่ากว่า 24 ชม. และคืนผลเหมือนเดิมทุกไบต์
      await client.query(
        `INSERT INTO idempotency_keys (key, request_hash, response_status, response_body, created_at)
         VALUES ($1, $2, 201, $3, NOW())
         ON CONFLICT (key) DO UPDATE
         SET request_hash = EXCLUDED.request_hash,
             response_status = EXCLUDED.response_status,
             response_body = EXCLUDED.response_body,
             created_at = NOW()`,
        [idempotencyKey, reqHash, bodyText]
      );

      return { status: 201, bodyText, created: true };
    });

    if (result.created) {
      await redis.del('cache:products:all');
    }

    res.status(result.status).type('application/json').send(result.bodyText);
  } catch (err) {
    next(err);
  }
});

// 3. POST /api/v1/orders/track (สำหรับ Guest — IP Rate Limit -> Checksum -> Order Rate Limit -> Anti-Enumeration)
ordersRouter.post('/track', async (req: Request, res: Response, next: NextFunction) => {
  const startMs = Date.now();
  try {
    // ตรวจ IP Rate Limit ก่อน (10 ครั้ง/นาที/IP) เพื่อกันยิงสุ่มเลขออเดอร์จำนวนมาก
    const ip = req.ip || 'unknown';
    const ipKey = `rl:track:ip:${ip}`;
    const ipCount = await redis.incr(ipKey);
    if (ipCount === 1) await redis.expire(ipKey, 60);

    if (ipCount > 10) {
      const ttl = Math.max(await redis.ttl(ipKey), 1);
      throw new AppError(429, 'RATE_LIMITED', 'Too Many Requests', 'Please retry later', {
        'Retry-After': String(ttl),
      });
    }

    const orderId = String(req.body?.order_id || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();

    if (!isValidOrderId(orderId)) {
      throw new AppError(400, 'INVALID_ORDER_ID', 'Invalid Order ID', 'Order ID format or checksum is invalid');
    }

    // ตรวจ Order Rate Limit (5 ครั้ง/นาที/order_id)
    const ordKey = `rl:track:ord:${orderId}`;
    const ordCount = await redis.incr(ordKey);
    if (ordCount === 1) await redis.expire(ordKey, 60);

    if (ordCount > 5) {
      const ttl = Math.max(await redis.ttl(ordKey), 1);
      throw new AppError(429, 'RATE_LIMITED', 'Too Many Requests', 'Please retry later', {
        'Retry-After': String(ttl),
      });
    }

    const orderRes = await pool.query(
      `SELECT id, email, status, subtotal_satang, discount_satang, net_satang, fee_satang, total_satang, vat_satang, expires_at, created_at
       FROM orders WHERE id = $1`,
      [orderId]
    );

    const row = orderRes.rows[0];
    const matched = Boolean(row && row.email.toLowerCase() === email);

    // หน่วงเวลาขั้นต่ำให้เท่ากันทุกกรณี เพื่อป้องกัน Timing Enumeration
    const elapsed = Date.now() - startMs;
    if (elapsed < 80) {
      await new Promise((r) => setTimeout(r, 80 - elapsed));
    }

    if (!matched) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order not found or email does not match');
    }

    const [itemsRes, eventsRes] = await Promise.all([
      pool.query(`SELECT sku, product_name, unit_price_satang, qty FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
      pool.query(`SELECT id, from_status, to_status, reason, created_at FROM order_events WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
    ]);

    res.json({
      id: row.id,
      status: row.status,
      subtotal_satang: Number(row.subtotal_satang),
      discount_satang: Number(row.discount_satang),
      net_satang: Number(row.net_satang),
      fee_satang: Number(row.fee_satang),
      total_satang: Number(row.total_satang),
      vat_satang: Number(row.vat_satang),
      expires_at: row.expires_at,
      items: itemsRes.rows.map((i) => ({ ...i, unit_price_satang: Number(i.unit_price_satang) })),
      events: eventsRes.rows.map((e) => ({ ...e, id: Number(e.id) })),
      stream_token: signTrackToken(row.id),
    });
  } catch (err) {
    next(err);
  }
});

// 4. GET /api/v1/orders/:id (ป้องกัน IDOR: ลูกค้า A ดูของลูกค้า B -> 404 เท่านั้น)
ordersRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderId = asString(req.params.id);
    if (!isValidOrderId(orderId)) {
      throw new AppError(400, 'INVALID_ORDER_ID', 'Invalid Order ID', 'Order ID checksum mismatch');
    }

    const reqWithAuth = req as Request & { user?: { email: string }; admin?: { email: string; role: string } };
    if (!reqWithAuth.user && !reqWithAuth.admin) {
      throw new AppError(401, 'UNAUTHORIZED', 'Unauthorized', 'Authentication required');
    }

    const orderRes = await pool.query(`SELECT * FROM orders WHERE id = $1`, [orderId]);
    const order = orderRes.rows[0];

    // ถ้าไม่พบออเดอร์ หรือ ลูกค้า A มาขอดูออเดอร์ลูกค้า B -> ตอบ 404 เท่านั้น ห้ามตอบ 403
    if (!order || (!reqWithAuth.admin && order.email.toLowerCase() !== reqWithAuth.user!.email.toLowerCase())) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order does not exist');
    }

    const [itemsRes, eventsRes] = await Promise.all([
      pool.query(`SELECT sku, product_name, unit_price_satang, qty FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
      pool.query(`SELECT id, from_status, to_status, actor, reason, created_at FROM order_events WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
    ]);

    res.json({
      ...order,
      subtotal_satang: Number(order.subtotal_satang),
      discount_satang: Number(order.discount_satang),
      net_satang: Number(order.net_satang),
      fee_satang: Number(order.fee_satang),
      total_satang: Number(order.total_satang),
      vat_satang: Number(order.vat_satang),
      refunded_satang: Number(order.refunded_satang),
      items: itemsRes.rows.map((i) => ({ ...i, unit_price_satang: Number(i.unit_price_satang) })),
      events: eventsRes.rows.map((e) => ({ ...e, id: Number(e.id) })),
    });
  } catch (err) {
    next(err);
  }
});

// 5. GET /api/v1/orders/:id/events (SSE Real-time + Last-Event-ID + ป้องกัน IDOR)
ordersRouter.get('/:id/events', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderId = asString(req.params.id);
    if (!isValidOrderId(orderId)) {
      throw new AppError(400, 'INVALID_ORDER_ID', 'Invalid Order ID', 'Invalid checksum');
    }

    const reqWithAuth = req as Request & { user?: { email: string }; admin?: { role: string } };
    const tokenOk = verifyTrackToken(orderId, typeof req.query.token === 'string' ? req.query.token : undefined);

    if (!reqWithAuth.admin && !tokenOk) {
      if (!reqWithAuth.user) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order not found');
      }
      const ownCheck = await pool.query(
        `SELECT 1 FROM orders WHERE id = $1 AND LOWER(email) = LOWER($2)`,
        [orderId, reqWithAuth.user.email]
      );
      if (!ownCheck.rowCount) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order not found');
      }
    }

    const lastEventIdHeader = req.header('Last-Event-ID') || String(req.query.lastEventId || '0');
    let lastSentId = Number.parseInt(lastEventIdHeader, 10) || 0;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (ev: { id: number; to_status: string; reason: string; created_at: string }) => {
      if (ev.id <= lastSentId) return;
      lastSentId = ev.id;
      res.write(`id: ${ev.id}\n`);
      res.write(`event: order_status\n`);
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    let ready = false;
    const buffer: Array<{ id: number; to_status: string; reason: string; created_at: string }> = [];

    const unsubscribe = await subscribeOrderEvents(orderId, (raw) => {
      const ev = JSON.parse(raw);
      if (!ready) {
        buffer.push(ev);
      } else {
        sendEvent(ev);
      }
    });

    const missedRes = await pool.query(
      `SELECT id, from_status, to_status, reason, created_at
       FROM order_events
       WHERE order_id = $1 AND id > $2
       ORDER BY id ASC`,
      [orderId, lastSentId]
    );

    for (const row of missedRes.rows) {
      sendEvent({ ...row, id: Number(row.id) });
    }

    ready = true;
    for (const ev of buffer) {
      sendEvent({ ...ev, id: Number(ev.id) });
    }
    buffer.length = 0;

    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 25000);

    req.on('close', async () => {
      clearInterval(heartbeat);
      await unsubscribe();
      res.end();
    });
  } catch (err) {
    next(err);
  }
});