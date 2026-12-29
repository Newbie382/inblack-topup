import crypto from 'crypto';
import { Pool, PoolClient } from 'pg';
import Redis from 'ioredis';
import { Queue, Worker, Job } from 'bullmq';
import nodemailer from 'nodemailer';

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://inblack:inblack_pass@postgres:5432/inblack_db';
const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';
const MOCK_GAME_URL = process.env.MOCK_GAME_URL || 'http://mock-game:4002';
const MOCK_GAME_TIMEOUT_MS = Math.max(1000, Number(process.env.MOCK_GAME_TIMEOUT_MS || '8000') || 8000);
const EXPIRY_POLL_MS = Math.max(1000, Number(process.env.EXPIRY_POLL_MS || '2000') || 2000);
const STUCK_POLL_MS = Math.max(5000, Number(process.env.STUCK_POLL_MS || '20000') || 20000);
const STUCK_THRESHOLD_SECONDS = Math.max(20, Number(process.env.STUCK_THRESHOLD_SECONDS || '60') || 60);

const pool = new Pool({ connectionString: DATABASE_URL, max: 15 });
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

const fulfillmentQueue = new Queue('fulfillment', {
  connection: { url: REDIS_URL },
  defaultJobOptions: {
    attempts: 6,
    backoff: { type: 'custom' },
    removeOnComplete: 1000,
    removeOnFail: false,
  },
});

const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'mailpit',
  port: Number(process.env.SMTP_PORT || '1025'),
  secure: false,
});

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!user || !domain) return '***';
  return `${user.slice(0, 2)}***@${domain}`;
}

function formatSatangToBaht(satangStr: string | number): string {
  const n = BigInt(satangStr);
  const baht = (n / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const satang = (n % 100n).toString().padStart(2, '0');
  return `${baht}.${satang}`;
}

function logJson(level: 'info' | 'warn' | 'error', data: Record<string, unknown>): void {
  const safe = { ...data };
  if (typeof safe.email === 'string') safe.email = maskEmail(safe.email);
  console.log(JSON.stringify({
    service: 'worker',
    level,
    timestamp: new Date().toISOString(),
    ...safe,
  }));
}

async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

interface OrderEventRow {
  id: string;
  order_id: string;
  from_status: string | null;
  to_status: string;
  actor: string;
  reason: string;
  created_at: string;
}

async function publishOrderEvent(ev: OrderEventRow): Promise<void> {
  await redis.publish(
    `order_events:${ev.order_id}`,
    JSON.stringify({ ...ev, id: Number(ev.id) })
  );
}

async function transitionOrder(
  client: PoolClient,
  orderId: string,
  fromStatus: string,
  toStatus: string,
  actor: string,
  reason: string
): Promise<OrderEventRow> {
  await client.query(`UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2`, [toStatus, orderId]);
  const r = await client.query<OrderEventRow>(
    `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, order_id, from_status, to_status, actor, reason, created_at`,
    [orderId, fromStatus, toStatus, actor, reason]
  );
  return r.rows[0];
}

async function sendReceiptEmail(orderId: string, requestId: string): Promise<void> {
  try {
    const [ordRes, itemsRes] = await Promise.all([
      pool.query(`SELECT * FROM orders WHERE id = $1`, [orderId]),
      pool.query(`SELECT sku, product_name, unit_price_satang, qty FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]),
    ]);
    if (!ordRes.rowCount) return;

    const o = ordRes.rows[0];
    const itemLines = itemsRes.rows
      .map((it) => `- ${it.product_name} (${it.sku}) x${it.qty} @ ฿${formatSatangToBaht(it.unit_price_satang)}`)
      .join('\n');

    await mailer.sendMail({
      from: 'receipt@inblackm.local',
      to: o.email,
      subject: `[InBlackM] ใบเสร็จรับเงินออเดอร์ ${o.id}`,
      text: [
        `ขอบคุณที่ใช้บริการ InBlackM Top-Up`,
        `เลขออเดอร์: ${o.id}`,
        `สถานะ: เสร็จสิ้น (COMPLETED)`,
        `รายการสินค้า:`,
        itemLines,
        `------------------------------------`,
        `ยอดสินค้า (Subtotal): ฿${formatSatangToBaht(o.subtotal_satang)}`,
        `ส่วนลด (Discount): -฿${formatSatangToBaht(o.discount_satang)}`,
        `ยอดสุทธิ (Net): ฿${formatSatangToBaht(o.net_satang)}`,
        `ค่าธรรมเนียม (Fee): ฿${formatSatangToBaht(o.fee_satang)}`,
        `ยอดชำระรวม (Total): ฿${formatSatangToBaht(o.total_satang)}`,
        `ภาษีมูลค่าเพิ่ม 7% (VAT รวมแล้ว): ฿${formatSatangToBaht(o.vat_satang)}`,
      ].join('\n'),
    });
    logJson('info', { request_id: requestId, event: 'receipt_email_sent', order_id: orderId, email: o.email });
  } catch (err) {
    logJson('warn', { request_id: requestId, event: 'receipt_email_failed', order_id: orderId, error: String(err) });
  }
}

// หัวใจกันเติมเกมซ้ำ: เช็ก GET /topups/{ref} ก่อนยิง POST /topups เสมอ
async function fulfillSingleItem(
  itemRef: string,
  gameUid: string,
  sku: string,
  qty: number,
  requestId: string
): Promise<'already_fulfilled' | 'fulfilled_now'> {
  const checkResp = await fetch(`${MOCK_GAME_URL}/topups/${encodeURIComponent(itemRef)}`, {
    method: 'GET',
    headers: { 'X-Request-Id': requestId },
    signal: AbortSignal.timeout(MOCK_GAME_TIMEOUT_MS),
  });

  if (checkResp.status === 200) {
    logJson('info', { request_id: requestId, event: 'topup_already_completed_on_provider', reference: itemRef });
    return 'already_fulfilled';
  }

  if (checkResp.status !== 404) {
    throw new Error(`mock-game GET /topups/${itemRef} returned unexpected status ${checkResp.status}`);
  }

  const postResp = await fetch(`${MOCK_GAME_URL}/topups`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
    },
    body: JSON.stringify({
      reference: itemRef,
      game_uid: gameUid,
      sku,
      qty,
    }),
    signal: AbortSignal.timeout(MOCK_GAME_TIMEOUT_MS),
  });

  if (!postResp.ok) {
    const bodyText = await postResp.text().catch(() => '');
    throw new Error(`mock-game POST /topups failed (${postResp.status}): ${bodyText}`);
  }

  logJson('info', { request_id: requestId, event: 'topup_post_succeeded', reference: itemRef });
  return 'fulfilled_now';
}

async function processFulfillmentJob(job: Job<{ orderId: string; requestId?: string }>): Promise<void> {
  const orderId = job.data.orderId;
  const requestId = job.data.requestId || crypto.randomUUID();
  const lockKey = `lock:fulfill:${orderId}`;
  const lockToken = crypto.randomUUID();

  const acquired = await redis.set(lockKey, lockToken, 'PX', 30_000, 'NX');
  if (!acquired) {
    throw new Error(`Order ${orderId} is currently locked by another fulfillment attempt`);
  }

  try {
    const prep = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT id, status, game_uid FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
      if (!ordRes.rowCount) return { skip: true, reason: 'not_found' as const };

      const order = ordRes.rows[0];
      if (['COMPLETED', 'REFUNDED', 'EXPIRED', 'PAYMENT_FAILED'].includes(order.status)) {
        return { skip: true, reason: `terminal_${order.status}` as const };
      }

      const baseRef = `TOPUP-${order.id}`;
      await client.query(
        `INSERT INTO fulfillments (order_id, reference, status, attempts, last_attempt_at)
         VALUES ($1, $2, 'IN_PROGRESS', 1, NOW())
         ON CONFLICT (order_id) DO UPDATE
         SET status = 'IN_PROGRESS',
             attempts = fulfillments.attempts + 1,
             last_attempt_at = NOW()`,
        [order.id, baseRef]
      );

      let eventToEmit: OrderEventRow | null = null;
      if (order.status === 'IN_QUEUE') {
        eventToEmit = await transitionOrder(client, order.id, 'IN_QUEUE', 'IN_PROGRESS', 'worker', 'Started game top-up');
      } else if (order.status === 'IN_PROGRESS') {
        await client.query(`UPDATE orders SET updated_at = NOW() WHERE id = $1`, [order.id]);
      } else {
        return { skip: true, reason: `unexpected_status_${order.status}` as const };
      }

      const itemsRes = await client.query<{ sku: string; qty: number }>(
        `SELECT sku, qty FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
        [order.id]
      );

      return {
        skip: false,
        baseRef,
        gameUid: order.game_uid as string,
        items: itemsRes.rows,
        eventToEmit,
      };
    });

    if (prep.skip || !prep.items) {
      logJson('info', { request_id: requestId, event: 'fulfillment_skipped', order_id: orderId, reason: prep.reason });
      return;
    }

    if (prep.eventToEmit) {
      await publishOrderEvent(prep.eventToEmit);
    }

    for (const item of prep.items) {
      const itemRef = prep.items.length === 1 ? prep.baseRef! : `${prep.baseRef!}-${item.sku}`;
      await fulfillSingleItem(itemRef, prep.gameUid!, item.sku, item.qty, requestId);
    }

    const completedEv = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
      if (!ordRes.rowCount || ordRes.rows[0].status === 'COMPLETED') return null;

      await client.query(`UPDATE fulfillments SET status = 'COMPLETED', last_attempt_at = NOW() WHERE order_id = $1`, [orderId]);
      return transitionOrder(client, orderId, ordRes.rows[0].status, 'COMPLETED', 'worker', 'Game top-up completed');
    });

    if (completedEv) {
      await publishOrderEvent(completedEv);
      await sendReceiptEmail(orderId, requestId);
    }
  } finally {
    await redis.eval(
      `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
      1,
      lockKey,
      lockToken
    );
  }
}

const fulfillmentWorker = new Worker<{ orderId: string; requestId?: string }>(
  'fulfillment',
  processFulfillmentJob,
  {
    connection: { url: REDIS_URL },
    concurrency: 10,
    settings: {
      backoffStrategy: (attemptsMade: number) => {
        const expDelay = Math.min(1000 * (2 ** Math.max(attemptsMade - 1, 0)), 30_000);
        const jitter = Math.floor(Math.random() * 1000);
        return expDelay + jitter;
      },
    },
  }
);

fulfillmentWorker.on('failed', async (job, err) => {
  if (!job) return;
  const maxAttempts = job.opts.attempts ?? 6;
  const orderId = job.data.orderId;
  const requestId = job.data.requestId || 'unknown';

  logJson('warn', {
    request_id: requestId,
    event: 'fulfillment_attempt_failed',
    order_id: orderId,
    attempt: job.attemptsMade,
    max_attempts: maxAttempts,
    error: err.message,
  });

  if (job.attemptsMade >= maxAttempts) {
    try {
      const failedEv = await withTransaction(async (client) => {
        const ordRes = await client.query(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [orderId]);
        if (!ordRes.rowCount) return null;
        const st = ordRes.rows[0].status as string;
        if (st !== 'IN_PROGRESS' && st !== 'IN_QUEUE') return null;

        await client.query(`UPDATE fulfillments SET status = 'FAILED', last_attempt_at = NOW() WHERE order_id = $1`, [orderId]);
        if (st === 'IN_QUEUE') {
          await transitionOrder(client, orderId, 'IN_QUEUE', 'IN_PROGRESS', 'worker', 'Final failure transition');
        }
        return transitionOrder(client, orderId, 'IN_PROGRESS', 'FAILED', 'worker', `Moved to DLQ after ${maxAttempts} attempts: ${err.message}`);
      });

      if (failedEv) {
        await publishOrderEvent(failedEv);
        logJson('error', { request_id: requestId, event: 'order_moved_to_dlq', order_id: orderId });
      }
    } catch (e) {
      logJson('error', { request_id: requestId, event: 'dlq_status_update_failed', order_id: orderId, error: String(e) });
    }
  }
});

// 2. Order Expiry Cron: ล็อกเรียงตาม SKU + Voucher ก่อนคืนเพื่อกัน Deadlock
async function runOrderExpirySweep(): Promise<void> {
  const expiredEvents: OrderEventRow[] = [];

  await withTransaction(async (client) => {
    const expiredRes = await client.query<{ id: string; voucher_code: string | null }>(
      `SELECT id, voucher_code
       FROM orders
       WHERE status = 'PENDING_PAYMENT' AND expires_at <= NOW()
       ORDER BY expires_at ASC
       LIMIT 50
       FOR UPDATE SKIP LOCKED`
    );

    for (const ord of expiredRes.rows) {
      const itemsRes = await client.query<{ sku: string; qty: number }>(
        `SELECT sku, qty FROM order_items WHERE order_id = $1 ORDER BY sku ASC`,
        [ord.id]
      );

      const skus = itemsRes.rows.map((i) => i.sku);
      if (skus.length > 0) {
        await client.query(
          `SELECT sku FROM products WHERE sku = ANY($1::varchar[]) ORDER BY sku ASC FOR UPDATE`,
          [skus]
        );
      }

      for (const it of itemsRes.rows) {
        await client.query(
          `UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE sku = $2 AND stock IS NOT NULL`,
          [it.qty, it.sku]
        );
      }

      if (ord.voucher_code) {
        await client.query(`SELECT code FROM vouchers WHERE code = $1 FOR UPDATE`, [ord.voucher_code]);
        await client.query(
          `UPDATE vouchers SET used_count = GREATEST(used_count - 1, 0) WHERE code = $1`,
          [ord.voucher_code]
        );
      }

      const ev = await transitionOrder(client, ord.id, 'PENDING_PAYMENT', 'EXPIRED', 'worker', 'Order TTL expired');
      expiredEvents.push(ev);
    }
  });

  if (expiredEvents.length > 0) {
    await redis.del('cache:products:all');
    for (const ev of expiredEvents) {
      await publishOrderEvent(ev);
      logJson('info', { event: 'order_expired', order_id: ev.order_id });
    }
  }
}

// 3. Stuck IN_PROGRESS Recovery: ห้ามค้างใน IN_PROGRESS เกิน 2 นาทีหลังระบบกลับมาทำงาน
async function runStuckInProgressSweep(): Promise<void> {
  const recoveredEvents: OrderEventRow[] = [];

  await withTransaction(async (client) => {
    const stuckRes = await client.query<{ id: string }>(
      `SELECT id
       FROM orders
       WHERE status = 'IN_PROGRESS'
         AND updated_at < NOW() - ($1 || ' seconds')::interval
       ORDER BY updated_at ASC
       LIMIT 50
       FOR UPDATE SKIP LOCKED`,
      [STUCK_THRESHOLD_SECONDS]
    );

    for (const ord of stuckRes.rows) {
      await client.query(`UPDATE fulfillments SET status = 'PENDING' WHERE order_id = $1`, [ord.id]);
      const ev = await transitionOrder(
        client,
        ord.id,
        'IN_PROGRESS',
        'IN_QUEUE',
        'worker',
        `Recovered stuck IN_PROGRESS order after ${STUCK_THRESHOLD_SECONDS}s`
      );
      recoveredEvents.push(ev);
    }
  });

  for (const ev of recoveredEvents) {
    await publishOrderEvent(ev);
    await fulfillmentQueue.add(
      'fulfill',
      { orderId: ev.order_id, requestId: `recover-${crypto.randomUUID()}` },
      { jobId: `recover-${ev.order_id}-${Date.now()}` }
    );
    logJson('warn', { event: 'stuck_order_recovered', order_id: ev.order_id });
  }
}

const expiryTimer = setInterval(() => {
  runOrderExpirySweep().catch((e) => logJson('error', { event: 'expiry_sweep_error', error: String(e) }));
}, EXPIRY_POLL_MS);

const stuckTimer = setInterval(() => {
  runStuckInProgressSweep().catch((e) => logJson('error', { event: 'stuck_sweep_error', error: String(e) }));
}, STUCK_POLL_MS);

runOrderExpirySweep().catch((e) => logJson('error', { event: 'initial_expiry_sweep_error', error: String(e) }));
runStuckInProgressSweep().catch((e) => logJson('error', { event: 'initial_stuck_sweep_error', error: String(e) }));

logJson('info', { msg: 'InBlackM worker started' });

async function shutdown(): Promise<void> {
  clearInterval(expiryTimer);
  clearInterval(stuckTimer);
  await fulfillmentWorker.close();
  await fulfillmentQueue.close();
  await redis.quit();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });