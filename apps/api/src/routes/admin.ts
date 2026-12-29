import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { parse } from 'csv-parse/sync';
import { pool, withTransaction } from '../lib/db';
import { redis, fulfillmentQueue, publishOrderEvent } from '../lib/redis';
import { AppError } from '../lib/errors';
import { asString } from '../lib/http';
import { maskEmail, maskGameUid, logJson } from '../lib/logger';
import { OrderStatus, RecordedOrderEvent, transitionOrder } from '../domain/stateMachine';

export const adminRouter = Router();

type AdminRole = 'viewer' | 'support' | 'finance' | 'superadmin';

interface AdminRequest extends Request {
  admin?: { email: string; role: AdminRole };
}

function requireRole(...roles: AdminRole[]) {
  return (req: AdminRequest, _res: Response, next: NextFunction) => {
    if (!req.admin) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Unauthorized', 'Admin login required'));
    }
    if (!roles.includes(req.admin.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'Insufficient Permissions', 'Your role cannot perform this action'));
    }
    next();
  };
}

// 1. GET /api/v1/admin/orders (Cursor Pagination + Filter status/วันที่/ค้นหา — p95 < 200ms บน 100k แถว)
adminRouter.get('/orders', requireRole('viewer', 'support', 'finance', 'superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null;
    const fromDate = typeof req.query.from_date === 'string' && req.query.from_date.trim() ? req.query.from_date.trim() : null;
    const toDate = typeof req.query.to_date === 'string' && req.query.to_date.trim() ? req.query.to_date.trim() : null;
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : null;

    const params: unknown[] = [];
    const conditions: string[] = [];

    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (fromDate) {
      params.push(fromDate);
      conditions.push(`created_at >= $${params.length}::timestamptz`);
    }
    if (toDate) {
      params.push(toDate);
      conditions.push(`created_at <= $${params.length}::timestamptz`);
    }
    if (q) {
      params.push(`%${q}%`);
      conditions.push(`(id ILIKE $${params.length} OR email ILIKE $${params.length} OR game_uid ILIKE $${params.length})`);
    }
    if (cursor) {
      try {
        const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { c: string; i: string };
        params.push(decoded.c, decoded.i);
        conditions.push(`(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::varchar)`);
      } catch {
        throw new AppError(400, 'INVALID_CURSOR', 'Invalid Cursor', 'Malformed pagination cursor');
      }
    }

    params.push(limit + 1);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const sql = `
      SELECT id, email, game_uid, status, payment_method, total_satang, refunded_satang, created_at
      FROM orders
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $${params.length}
    `;

    const result = await pool.query(sql, params);
    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;

    const canSeePii = req.admin!.role !== 'viewer';
    const items = rows.map((r) => ({
      id: r.id,
      email: canSeePii ? r.email : maskEmail(r.email),
      game_uid: canSeePii ? r.game_uid : maskGameUid(r.game_uid),
      status: r.status,
      payment_method: r.payment_method,
      total_satang: Number(r.total_satang),
      refunded_satang: Number(r.refunded_satang),
      created_at: r.created_at,
    }));

    const last = rows[rows.length - 1];
    const nextCursor = hasMore
      ? Buffer.from(JSON.stringify({ c: last.created_at, i: last.id })).toString('base64url')
      : null;

    res.json({ items, next_cursor: nextCursor });
  } catch (err) {
    next(err);
  }
});

// 2. GET /api/v1/admin/orders/:id (Timeline + Webhook + Fulfillment)
adminRouter.get('/orders/:id', requireRole('viewer', 'support', 'finance', 'superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const orderId = asString(req.params.id);
    const [ordRes, itemsRes, evRes, whRes, fulRes] = await Promise.all([
      pool.query(`SELECT * FROM orders WHERE id = $1`, [orderId]),
      pool.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
      pool.query(`SELECT * FROM order_events WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
      pool.query(`SELECT * FROM processed_webhooks WHERE order_id = $1 ORDER BY received_at ASC`, [orderId]),
      pool.query(`SELECT * FROM fulfillments WHERE order_id = $1`, [orderId]),
    ]);

    if (!ordRes.rowCount) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order does not exist');
    }

    const o = ordRes.rows[0];
    const canSeePii = req.admin!.role !== 'viewer';

    res.json({
      order: {
        ...o,
        email: canSeePii ? o.email : maskEmail(o.email),
        game_uid: canSeePii ? o.game_uid : maskGameUid(o.game_uid),
        subtotal_satang: Number(o.subtotal_satang),
        discount_satang: Number(o.discount_satang),
        net_satang: Number(o.net_satang),
        fee_satang: Number(o.fee_satang),
        total_satang: Number(o.total_satang),
        vat_satang: Number(o.vat_satang),
        refunded_satang: Number(o.refunded_satang),
      },
      items: itemsRes.rows.map((i) => ({ ...i, unit_price_satang: Number(i.unit_price_satang) })),
      events: evRes.rows.map((e) => ({ ...e, id: Number(e.id) })),
      webhooks: whRes.rows.map((w) => ({ ...w, amount_satang: Number(w.amount_satang) })),
      fulfillment: fulRes.rows[0] || null,
    });
  } catch (err) {
    next(err);
  }
});

// 3. POST /api/v1/admin/orders/:id/refund (Finance ขึ้นไป — กันคืนเงินเกินยอด 100%)
adminRouter.post('/orders/:id/refund', requireRole('finance', 'superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const reqId = asString(req.headers['x-request-id']);
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Missing Header', 'Idempotency-Key is required for refund');
    }

    const orderId = asString(req.params.id);
    const amountSatang = Number(req.body?.amount_satang);
    const reason = String(req.body?.reason || 'Admin refund');

    if (!Number.isSafeInteger(amountSatang) || amountSatang <= 0) {
      throw new AppError(400, 'INVALID_AMOUNT', 'Invalid Refund Amount', 'amount_satang must be a positive integer');
    }

    const reqHash = crypto.createHash('sha256').update(JSON.stringify({ orderId, amountSatang, reason })).digest('hex');
    let eventToPublish: RecordedOrderEvent | null = null;

    const result = await withTransaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`idem:refund:${idempotencyKey}`]);

      const existing = await client.query(
        `SELECT request_hash, response_status, response_body
         FROM idempotency_keys
         WHERE key = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [`refund:${idempotencyKey}`]
      );
      if (existing.rowCount) {
        if (existing.rows[0].request_hash !== reqHash) {
          throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Key Reused', 'Different payload for refund idempotency key');
        }
        return { status: existing.rows[0].response_status as number, body: existing.rows[0].response_body, executed: false };
      }

      // ล็อกแถวออเดอร์กัน Finance 2 คนกดพร้อมกัน
      const ordRes = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
      if (!ordRes.rowCount) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order does not exist');
      }

      const order = ordRes.rows[0];
      const refundableStatuses: OrderStatus[] = ['PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW'];
      if (!refundableStatuses.includes(order.status as OrderStatus)) {
        throw new AppError(
          409,
          'INVALID_TRANSITION',
          'Order Not Refundable',
          `Cannot refund order in status ${order.status}`
        );
      }

      const total = Number(order.total_satang);
      const alreadyRefunded = Number(order.refunded_satang);

      if (alreadyRefunded + amountSatang > total) {
        throw new AppError(
          409,
          'REFUND_EXCEEDS_TOTAL',
          'Refund Limit Exceeded',
          `Remaining refundable amount is ${total - alreadyRefunded} satang`
        );
      }

      const newRefunded = alreadyRefunded + amountSatang;
      await client.query(`UPDATE orders SET refunded_satang = $1, updated_at = NOW() WHERE id = $2`, [newRefunded, orderId]);

      if (newRefunded === total && order.status !== 'REFUNDED') {
        eventToPublish = await transitionOrder(
          client, orderId, order.status as OrderStatus, 'REFUNDED', req.admin!.email, `Full refund (${amountSatang} satang): ${reason}`
        );
      } else {
        const evRes = await client.query<RecordedOrderEvent>(
          `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
           VALUES ($1, $2, $2, $3, $4)
           RETURNING id, order_id, from_status, to_status, actor, reason, created_at`,
          [orderId, order.status, req.admin!.email, `Partial refund (${amountSatang} satang): ${reason}`]
        );
        eventToPublish = evRes.rows[0];
      }

      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'ORDER_REFUND', 'order', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, orderId, JSON.stringify({ amount_satang: amountSatang, reason })]
      );

      const body = {
        order_id: orderId,
        refunded_now_satang: amountSatang,
        total_refunded_satang: newRefunded,
        remaining_satang: total - newRefunded,
        status: newRefunded === total ? 'REFUNDED' : order.status,
      };

      await client.query(
        `INSERT INTO idempotency_keys (key, request_hash, response_status, response_body, created_at)
         VALUES ($1, $2, 200, $3::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
         SET request_hash = EXCLUDED.request_hash,
             response_status = EXCLUDED.response_status,
             response_body = EXCLUDED.response_body,
             created_at = NOW()`,
        [`refund:${idempotencyKey}`, reqHash, JSON.stringify(body)]
      );

      return { status: 200, body, executed: true };
    });

    if (eventToPublish) {
      const ev = eventToPublish as RecordedOrderEvent;
      await publishOrderEvent(orderId, { ...ev, id: Number(ev.id) });
    }

    if (result.executed) {
      fetch(`${process.env.MOCK_PAY_URL || 'http://mock-pay:4001'}/refunds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': reqId },
        body: JSON.stringify({ order_id: orderId, amount_satang: amountSatang }),
      }).catch((e) => logJson('warn', { request_id: reqId, event: 'mock_pay_refund_notify_failed', error: String(e) }));
    }

    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

// 4. POST /api/v1/admin/orders/:id/retry-fulfillment (Support ขึ้นไป)
adminRouter.post('/orders/:id/retry-fulfillment', requireRole('support', 'finance', 'superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const reqId = asString(req.headers['x-request-id']);
    const orderId = asString(req.params.id);

    const ev = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
      if (!ordRes.rowCount) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order Not Found', 'Order does not exist');
      }

      const eventRow = await transitionOrder(
        client, orderId, ordRes.rows[0].status as OrderStatus, 'IN_QUEUE', req.admin!.email, 'Manual fulfillment retry'
      );

      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'ORDER_RETRY_FULFILLMENT', 'order', $3, '{}'::jsonb)`,
        [req.admin!.email, req.admin!.role, orderId]
      );

      return eventRow;
    });

    await publishOrderEvent(orderId, { ...ev, id: Number(ev.id) });
    await fulfillmentQueue.add(
      'fulfill',
      { orderId, requestId: reqId },
      { jobId: `fulfill-${orderId}-${Date.now()}` }
    );

    res.json({ order_id: orderId, status: 'IN_QUEUE' });
  } catch (err) {
    next(err);
  }
});

// 5. GET /api/v1/admin/audit-logs
adminRouter.get('/audit-logs', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(`SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 100`);
    res.json({ items: r.rows });
  } catch (err) {
    next(err);
  }
});

// 6. GET /api/v1/admin/dashboard (ตัวเลขสดสำหรับ Admin Dashboard)
adminRouter.get('/dashboard', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const [statsRes, counts] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 minute')::int AS orders_per_minute,
          COALESCE(SUM(total_satang) FILTER (
            WHERE created_at >= DATE_TRUNC('day', NOW())
              AND status IN ('PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED')
          ), 0)::bigint AS today_sales_satang
        FROM orders
      `),
      fulfillmentQueue.getJobCounts('waiting', 'active', 'failed', 'delayed'),
    ]);

    res.json({
      orders_per_minute: statsRes.rows[0].orders_per_minute,
      today_sales_satang: Number(statsRes.rows[0].today_sales_satang),
      queue: {
        waiting: counts.waiting || 0,
        active: counts.active || 0,
        delayed: counts.delayed || 0,
        dead_letter: counts.failed || 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

// 7. POST /api/v1/admin/reconciliation (Finance ขึ้นไป — เปรียบเทียบ Settlement CSV)
adminRouter.post('/reconciliation', requireRole('finance', 'superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const csvText = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
    if (!csvText.trim()) {
      throw new AppError(400, 'EMPTY_CSV', 'Empty CSV', 'Please provide settlement CSV content');
    }

    const records = parse(csvText, { columns: true, skip_empty_lines: true, trim: true }) as Array<{
      event_id: string;
      order_id: string;
      type: string;
      amount_satang: string;
      settled_at: string;
    }>;

    const dbOrders = await pool.query(`SELECT id, status, total_satang, refunded_satang FROM orders`);
    const orderMap = new Map(dbOrders.rows.map((r) => [r.id, r]));
    const seenOrderIds = new Set<string>();

    const providerOnly: unknown[] = [];
    const amountMismatch: unknown[] = [];
    const statusMismatch: unknown[] = [];

    for (const rec of records) {
      seenOrderIds.add(rec.order_id);
      const local = orderMap.get(rec.order_id);
      const providerAmt = Number.parseInt(rec.amount_satang, 10);

      if (!local) {
        providerOnly.push(rec);
        continue;
      }

      if (rec.type === 'payment.succeeded') {
        if (providerAmt !== Number(local.total_satang)) {
          amountMismatch.push({ order_id: rec.order_id, type: rec.type, provider_satang: providerAmt, local_satang: Number(local.total_satang) });
        }
        if (['PENDING_PAYMENT', 'EXPIRED', 'PAYMENT_FAILED'].includes(local.status)) {
          statusMismatch.push({ order_id: rec.order_id, provider_type: rec.type, local_status: local.status });
        }
      } else if (rec.type === 'payment.refunded') {
        if (providerAmt !== Number(local.refunded_satang)) {
          amountMismatch.push({ order_id: rec.order_id, type: rec.type, provider_satang: providerAmt, local_satang: Number(local.refunded_satang) });
        }
        if (Number(local.refunded_satang) === 0) {
          statusMismatch.push({ order_id: rec.order_id, provider_type: rec.type, local_status: local.status });
        }
      }
    }

    const systemOnly = dbOrders.rows
      .filter((o) => ['PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED'].includes(o.status) && !seenOrderIds.has(o.id))
      .map((o) => ({ order_id: o.id, status: o.status, total_satang: Number(o.total_satang) }));

    await pool.query(
      `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
       VALUES ($1, $2, 'RECONCILIATION_RUN', 'reconciliation', 'csv', $3::jsonb)`,
      [
        req.admin!.email,
        req.admin!.role,
        JSON.stringify({
          total_rows: records.length,
          provider_only: providerOnly.length,
          system_only: systemOnly.length,
          amount_mismatch: amountMismatch.length,
          status_mismatch: statusMismatch.length,
        }),
      ]
    );

    res.json({
      summary: {
        provider_only: providerOnly.length,
        system_only: systemOnly.length,
        amount_mismatch: amountMismatch.length,
        status_mismatch: statusMismatch.length,
      },
      discrepancies: { providerOnly, systemOnly, amountMismatch, statusMismatch },
    });
  } catch (err) {
    next(err);
  }
});

// 8. จัดการสินค้า (Viewer+ ดูได้, Superadmin แก้ไขได้)
adminRouter.get('/products', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(`SELECT sku, slug, name, price_satang, stock, max_per_order, max_per_email, is_active FROM products ORDER BY sku`);
    res.json({ items: r.rows.map((p) => ({ ...p, price_satang: Number(p.price_satang) })) });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/products/:sku', requireRole('superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const sku = asString(req.params.sku);
    const { name, price_satang, stock, is_active } = req.body as {
      name?: string;
      price_satang?: number;
      stock?: number | null;
      is_active?: boolean;
    };

    if (price_satang !== undefined && (!Number.isSafeInteger(price_satang) || price_satang < 0)) {
      throw new AppError(400, 'INVALID_PRICE', 'Invalid Price', 'price_satang must be a non-negative integer');
    }
    if (stock !== undefined && stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) {
      throw new AppError(400, 'INVALID_STOCK', 'Invalid Stock', 'stock must be null or a non-negative integer');
    }

    const updated = await withTransaction(async (client) => {
      const r = await client.query(
        `UPDATE products
         SET name         = COALESCE($1, name),
             price_satang = COALESCE($2, price_satang),
             stock        = CASE WHEN $3::boolean THEN $4::integer ELSE stock END,
             is_active    = COALESCE($5, is_active),
             updated_at   = NOW()
         WHERE sku = $6
         RETURNING sku, slug, name, price_satang, stock, max_per_order, max_per_email, is_active`,
        [
          name ?? null,
          price_satang ?? null,
          stock !== undefined,
          stock ?? null,
          is_active ?? null,
          sku,
        ]
      );

      if (!r.rowCount) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product Not Found', 'SKU does not exist');
      }

      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'PRODUCT_UPDATE', 'product', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, sku, JSON.stringify({ name, price_satang, stock, is_active })]
      );

      return r.rows[0];
    });

    await redis.del('cache:products:all');
    res.json({ ...updated, price_satang: Number(updated.price_satang) });
  } catch (err) {
    next(err);
  }
});

// 9. จัดการโค้ดส่วนลด (Viewer+ ดูได้, Superadmin สร้าง/แก้ไขได้)
adminRouter.get('/vouchers', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(`SELECT * FROM vouchers ORDER BY code`);
    res.json({
      items: r.rows.map((v) => ({
        ...v,
        max_discount_satang: v.max_discount_satang !== null ? Number(v.max_discount_satang) : null,
        min_subtotal_satang: Number(v.min_subtotal_satang),
      })),
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/vouchers', requireRole('superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const type = String(req.body?.type || '') as 'PERCENT' | 'FLAT';
    const value = Number(req.body?.value);
    const maxDiscount = req.body?.max_discount_satang ?? null;
    const minSubtotal = Number(req.body?.min_subtotal_satang ?? 0);
    const maxTotalUses = req.body?.max_total_uses ?? null;
    const maxPerEmail = req.body?.max_per_email ?? null;

    if (!code || !['PERCENT', 'FLAT'].includes(type) || !Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(minSubtotal) || minSubtotal < 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid Voucher', 'Invalid voucher fields (amounts must be integer satang)');
    }

    const created = await withTransaction(async (client) => {
      const r = await client.query(
        `INSERT INTO vouchers (code, type, value, max_discount_satang, min_subtotal_satang, max_total_uses, max_per_email)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [code, type, value, maxDiscount, minSubtotal, maxTotalUses, maxPerEmail]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'VOUCHER_CREATE', 'voucher', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, code, JSON.stringify({ type, value })]
      );
      return r.rows[0];
    });

    res.status(201).json({
      ...created,
      max_discount_satang: created.max_discount_satang !== null ? Number(created.max_discount_satang) : null,
      min_subtotal_satang: Number(created.min_subtotal_satang),
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/vouchers/:code', requireRole('superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const code = asString(req.params.code).toUpperCase();
    const { is_active, max_total_uses } = req.body as { is_active?: boolean; max_total_uses?: number | null };

    const updated = await withTransaction(async (client) => {
      const r = await client.query(
        `UPDATE vouchers
         SET is_active = COALESCE($1, is_active),
             max_total_uses = CASE WHEN $2::boolean THEN $3::integer ELSE max_total_uses END
         WHERE code = $4
         RETURNING *`,
        [is_active ?? null, max_total_uses !== undefined, max_total_uses ?? null, code]
      );
      if (!r.rowCount) throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Voucher Not Found', 'Voucher code not found');

      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'VOUCHER_UPDATE', 'voucher', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, code, JSON.stringify({ is_active, max_total_uses })]
      );
      return r.rows[0];
    });

    res.json({
      ...updated,
      max_discount_satang: updated.max_discount_satang !== null ? Number(updated.max_discount_satang) : null,
      min_subtotal_satang: Number(updated.min_subtotal_satang),
    });
  } catch (err) {
    next(err);
  }
});

// 10. จัดการผู้ใช้ Admin (Superadmin เท่านั้น)
adminRouter.get('/users', requireRole('superadmin'), async (_req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(`SELECT id, email, role, created_at FROM admin_users ORDER BY id ASC`);
    res.json({ items: r.rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/users', requireRole('superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || '') as AdminRole;

    if (!email.includes('@') || password.length < 8 || !['viewer', 'support', 'finance', 'superadmin'].includes(role)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid Admin Payload', 'Provide valid email, password (>=8 chars), and role');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await withTransaction(async (client) => {
      const r = await client.query(
        `INSERT INTO admin_users (email, password_hash, role)
         VALUES ($1, $2, $3)
         RETURNING id, email, role, created_at`,
        [email, passwordHash, role]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'ADMIN_USER_CREATE', 'admin_user', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, email, JSON.stringify({ role })]
      );
      return r.rows[0];
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

// 10. GET /api/v1/admin/products, /vouchers, /users และ POST/PATCH /vouchers (superadmin)
adminRouter.get('/products', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req, res, next) => {
  try {
    const r = await pool.query(`SELECT sku, slug, name, price_satang, stock, max_per_order, max_per_email, is_active FROM products ORDER BY sku`);
    res.json({ items: r.rows.map((p) => ({ ...p, price_satang: Number(p.price_satang) })) });
  } catch (err) { next(err); }
});

adminRouter.get('/vouchers', requireRole('viewer', 'support', 'finance', 'superadmin'), async (_req, res, next) => {
  try {
    const r = await pool.query(`SELECT * FROM vouchers ORDER BY code`);
    res.json({
      items: r.rows.map((v) => ({
        ...v,
        max_discount_satang: v.max_discount_satang !== null ? Number(v.max_discount_satang) : null,
        min_subtotal_satang: Number(v.min_subtotal_satang),
      })),
    });
  } catch (err) { next(err); }
});

adminRouter.post('/vouchers', requireRole('superadmin'), async (req: AdminRequest, res: Response, next: NextFunction) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const type = String(req.body?.type || '') as 'PERCENT' | 'FLAT';
    const value = Number(req.body?.value);
    const maxDiscount = req.body?.max_discount_satang ?? null;
    const minSubtotal = Number(req.body?.min_subtotal_satang ?? 0);
    const maxTotalUses = req.body?.max_total_uses ?? null;
    const maxPerEmail = req.body?.max_per_email ?? null;

    if (!code || !['PERCENT', 'FLAT'].includes(type) || !Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(minSubtotal) || minSubtotal < 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid Voucher', 'Invalid voucher fields (amounts must be integer satang)');
    }

    const created = await withTransaction(async (client) => {
      const r = await client.query(
        `INSERT INTO vouchers (code, type, value, max_discount_satang, min_subtotal_satang, max_total_uses, max_per_email)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [code, type, value, maxDiscount, minSubtotal, maxTotalUses, maxPerEmail]
      );
      await client.query(
        `INSERT INTO audit_logs (actor_email, actor_role, action, target_type, target_id, metadata)
         VALUES ($1, $2, 'VOUCHER_CREATE', 'voucher', $3, $4::jsonb)`,
        [req.admin!.email, req.admin!.role, code, JSON.stringify({ type, value })]
      );
      return r.rows[0];
    });

    res.status(201).json({
      ...created,
      max_discount_satang: created.max_discount_satang !== null ? Number(created.max_discount_satang) : null,
      min_subtotal_satang: Number(created.min_subtotal_satang),
    });
  } catch (err) { next(err); }
});

adminRouter.get('/users', requireRole('superadmin'), async (_req, res, next) => {
  try {
    const r = await pool.query(`SELECT id, email, role, created_at FROM admin_users ORDER BY id ASC`);
    res.json({ items: r.rows });
  } catch (err) { next(err); }
});