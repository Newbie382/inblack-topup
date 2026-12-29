import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { withTransaction } from '../lib/db';
import { fulfillmentQueue, publishOrderEvent, redis } from '../lib/redis';
import { AppError } from '../lib/errors';
import { asString } from '../lib/http';
import { OrderStatus, RecordedOrderEvent, transitionOrder } from '../domain/stateMachine';
import { logJson } from '../lib/logger';

export const webhooksRouter = Router();

const webhookPayloadSchema = z.object({
  event_id: z.string().min(1).max(128),
  type: z.enum(['payment.succeeded', 'payment.failed', 'payment.refunded']),
  order_id: z.string().min(1).max(32),
  amount_satang: z.number().int().nonnegative(),
  currency: z.literal('THB'),
  occurred_at: z.string().min(1),
});

function verifySignature(rawBody: Buffer, sigHeader: string | undefined, secret: string): void {
  if (!sigHeader) {
    throw new AppError(401, 'MISSING_SIGNATURE', 'Missing Signature', 'X-IBM-Signature header is required');
  }

  const parts = Object.fromEntries(
    sigHeader.split(',').map((p) => {
      const idx = p.indexOf('=');
      return [p.slice(0, idx).trim(), p.slice(idx + 1).trim()];
    })
  );

  const timestamp = Number(parts.t);
  const signature = parts.v1;
  if (!timestamp || !signature) {
    throw new AppError(401, 'INVALID_SIGNATURE_FORMAT', 'Invalid Signature', 'Malformed X-IBM-Signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > 300) {
    throw new AppError(401, 'SIGNATURE_EXPIRED', 'Timestamp Expired', 'Webhook timestamp exceeds 300s window');
  }

  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expectedHex = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');

  const sigBuf = Buffer.from(signature, 'hex');
  const expBuf = Buffer.from(expectedHex, 'hex');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid Signature', 'HMAC verification failed');
  }
}

webhooksRouter.post('/payment', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reqId = asString(req.headers['x-request-id']);
    const rawBody = req.body as Buffer;
    if (!Buffer.isBuffer(rawBody)) {
      throw new AppError(400, 'INVALID_RAW_BODY', 'Raw Body Required', 'Expected raw JSON buffer');
    }

    const secret = process.env.PAYMENT_WEBHOOK_SECRET || '';
    verifySignature(rawBody, req.header('X-IBM-Signature'), secret);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Invalid JSON', 'Webhook body is not valid JSON');
    }

    const parsed = webhookPayloadSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Invalid Webhook Payload', parsed.error.issues[0].message);
    }
    const payload = parsed.data;

    const eventsToPublish: RecordedOrderEvent[] = [];
    let enqueueOrderId: string | null = null;
    let triggerAutoRefund: { orderId: string; amountSatang: number } | null = null;
    let stockChanged = false;

    const outcome = await withTransaction(async (client) => {
      // กัน event_id ซ้ำแม้ยิงพร้อมกันหลายตัวในเวลาเดียวกัน
      const dedup = await client.query(
        `INSERT INTO processed_webhooks (event_id, order_id, event_type, amount_satang)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [payload.event_id, payload.order_id, payload.type, payload.amount_satang]
      );

      if (dedup.rowCount === 0) {
        return { duplicate: true };
      }

      const orderRes = await client.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [payload.order_id]);
      if (!orderRes.rowCount) {
        return { ignored: 'order_not_found' };
      }

      const order = orderRes.rows[0];
      const currentStatus = order.status as OrderStatus;
      const expectedTotal = Number(order.total_satang);

      if (payload.type === 'payment.succeeded') {
        // กรณี 1: ยอดจ่ายไม่ตรง -> NEEDS_REVIEW
        if (payload.amount_satang !== expectedTotal) {
          const ev = await transitionOrder(
            client, order.id, currentStatus, 'NEEDS_REVIEW', 'webhook',
            `Amount mismatch: expected ${expectedTotal}, got ${payload.amount_satang}`
          );
          eventsToPublish.push(ev);
          return { status: 'NEEDS_REVIEW' };
        }

        // กรณี 2: จ่ายสำเร็จซ้ำ (เลยขั้นรอจ่ายไปแล้ว)
        if (['PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'REFUNDED'].includes(currentStatus)) {
          return { ignored: 'already_paid' };
        }

        // กรณี 3: ลำดับสลับ payment.succeeded มาถึงหลัง PAYMENT_FAILED -> NEEDS_REVIEW (กัน 409)
        if (currentStatus === 'PAYMENT_FAILED' || currentStatus === 'FAILED' || currentStatus === 'NEEDS_REVIEW') {
          const ev = currentStatus === 'NEEDS_REVIEW'
            ? (await client.query<RecordedOrderEvent>(
                `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
                 VALUES ($1, $2, $2, 'webhook', $3) RETURNING *`,
                [order.id, currentStatus, `Out-of-order payment.succeeded (${payload.event_id}) received while in ${currentStatus}`]
              )).rows[0]
            : await transitionOrder(
                client, order.id, currentStatus, 'NEEDS_REVIEW', 'webhook',
                `Out-of-order payment.succeeded (${payload.event_id}) received after ${currentStatus}`
              );
          eventsToPublish.push(ev);
          return { status: 'NEEDS_REVIEW' };
        }

        // กรณี 4: payment.succeeded มาถึงหลัง EXPIRED -> เช็กทั้ง Stock และสิทธิ์ Voucher
        if (currentStatus === 'EXPIRED') {
          const itemsRes = await client.query(
            `SELECT sku, qty FROM order_items WHERE order_id = $1 ORDER BY sku ASC`,
            [order.id]
          );
          const skus = itemsRes.rows.map((r) => r.sku);
          const prodRes = await client.query(
            `SELECT sku, stock FROM products WHERE sku = ANY($1::varchar[]) ORDER BY sku ASC FOR UPDATE`,
            [skus]
          );

          const stockMap = new Map<string, number | null>(prodRes.rows.map((p) => [p.sku, p.stock]));
          const stockAvailable = itemsRes.rows.every((it) => {
            const st = stockMap.get(it.sku);
            return st === null || (st !== undefined && st >= it.qty);
          });

          let voucherAvailable = true;
          if (order.voucher_code) {
            const vRes = await client.query(
              `SELECT code, max_total_uses, used_count FROM vouchers WHERE code = $1 FOR UPDATE`,
              [order.voucher_code]
            );
            const v = vRes.rows[0];
            if (!v || (v.max_total_uses !== null && v.used_count >= v.max_total_uses)) {
              voucherAvailable = false;
            }
          }

          if (!stockAvailable || !voucherAvailable) {
            await client.query(`UPDATE orders SET refunded_satang = total_satang WHERE id = $1`, [order.id]);
            const reason = !stockAvailable
              ? 'Auto-refunded: payment succeeded after expiry and stock is no longer available'
              : 'Auto-refunded: payment succeeded after expiry and voucher quota is exhausted';
            const ev = await transitionOrder(client, order.id, 'EXPIRED', 'REFUNDED', 'webhook', reason);
            eventsToPublish.push(ev);
            triggerAutoRefund = { orderId: order.id, amountSatang: expectedTotal };
            return { status: 'AUTO_REFUNDED' };
          }

          for (const it of itemsRes.rows) {
            if (stockMap.get(it.sku) !== null) {
              await client.query(`UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE sku = $2`, [it.qty, it.sku]);
              stockChanged = true;
            }
          }
          if (order.voucher_code) {
            await client.query(`UPDATE vouchers SET used_count = used_count + 1 WHERE code = $1`, [order.voucher_code]);
          }
        }

        const evPaid = await transitionOrder(
          client, order.id, currentStatus, 'PAID', 'webhook', `Payment succeeded (${payload.event_id})`
        );
        const evQueue = await transitionOrder(
          client, order.id, 'PAID', 'IN_QUEUE', 'system', 'Queued for game fulfillment'
        );
        eventsToPublish.push(evPaid, evQueue);

        await client.query(
          `INSERT INTO fulfillments (order_id, reference, status)
           VALUES ($1, $2, 'PENDING')
           ON CONFLICT (order_id) DO NOTHING`,
          [order.id, `TOPUP-${order.id}`]
        );

        enqueueOrderId = order.id;
        return { status: 'IN_QUEUE' };
      }

      if (payload.type === 'payment.failed') {
        // ลำดับสลับ: ถ้าจ่ายสำเร็จไปแล้ว ห้ามย้อนสถานะเด็ดขาด
        if (currentStatus !== 'PENDING_PAYMENT') {
          return { ignored: 'out_of_order_payment_failed' };
        }
        const itemsRes = await client.query(`SELECT sku, qty FROM order_items WHERE order_id = $1 ORDER BY sku ASC`, [order.id]);
        const skus = itemsRes.rows.map((r) => r.sku);
        if (skus.length > 0) {
          await client.query(`SELECT sku FROM products WHERE sku = ANY($1::varchar[]) ORDER BY sku ASC FOR UPDATE`, [skus]);
        }
        for (const it of itemsRes.rows) {
          await client.query(`UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE sku = $2 AND stock IS NOT NULL`, [it.qty, it.sku]);
          stockChanged = true;
        }
        if (order.voucher_code) {
          await client.query(`SELECT code FROM vouchers WHERE code = $1 FOR UPDATE`, [order.voucher_code]);
          await client.query(`UPDATE vouchers SET used_count = GREATEST(used_count - 1, 0) WHERE code = $1`, [order.voucher_code]);
        }
        const ev = await transitionOrder(
          client, order.id, 'PENDING_PAYMENT', 'PAYMENT_FAILED', 'webhook', `Payment failed (${payload.event_id})`
        );
        eventsToPublish.push(ev);
        return { status: 'PAYMENT_FAILED' };
      }

      if (payload.type === 'payment.refunded') {
        const refundedNow = Number(order.refunded_satang);
        if (payload.amount_satang > expectedTotal) {
          const ev = await transitionOrder(
            client, order.id, currentStatus, 'NEEDS_REVIEW', 'webhook',
            `Provider refund amount (${payload.amount_satang}) exceeds order total (${expectedTotal})`
          );
          eventsToPublish.push(ev);
          return { status: 'NEEDS_REVIEW' };
        }
        const evRes = await client.query<RecordedOrderEvent>(
          `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
           VALUES ($1, $2, $2, 'webhook', $3) RETURNING *`,
          [order.id, currentStatus, `Provider confirmed refund ${payload.amount_satang} satang (local refunded=${refundedNow})`]
        );
        eventsToPublish.push(evRes.rows[0]);
        return { status: 'refund_recorded' };
      }

      return { status: 'acknowledged' };
    });

    if (stockChanged) {
      await redis.del('cache:products:all');
    }

    for (const ev of eventsToPublish) {
      await publishOrderEvent(ev.order_id, { ...ev, id: Number(ev.id) });
    }

    if (enqueueOrderId) {
      await fulfillmentQueue.add(
        'fulfill',
        { orderId: enqueueOrderId, requestId: reqId },
        { jobId: `fulfill-${enqueueOrderId}` }
      );
    }

    if (triggerAutoRefund) {
      fetch(`${process.env.MOCK_PAY_URL || 'http://mock-pay:4001'}/refunds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': reqId },
        body: JSON.stringify(triggerAutoRefund),
      }).catch((e) => logJson('error', { request_id: reqId, msg: 'Auto-refund call failed', error: String(e) }));
    }

    logJson('info', { service: 'api', request_id: reqId, event: 'webhook_processed', event_id: payload.event_id, order_id: payload.order_id, outcome });
    res.status(200).json({ received: true, ...outcome });
  } catch (err) {
    next(err);
  }
});