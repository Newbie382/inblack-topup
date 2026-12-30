import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { Pool } from 'pg';
import {
  API_BASE,
  DB_URL,
  MOCK_GAME_BASE,
  adminLogin,
  resetTestEnv,
  sendSignedWebhook,
  waitUntil,
} from '../helpers';

const pool = new Pool({ connectionString: DB_URL });

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetTestEnv();
});

describe('Concurrency: Invariants 5.4 (#1-#4) & Idempotency', () => {
  it('Invariant #1 (No Oversell): 150 concurrent orders for FLASH-SKIN-01 sell at most 100 units', async () => {
    const responses = await Promise.all(
      Array.from({ length: 150 }, (_, i) =>
        fetch(`${API_BASE}/api/v1/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `flash-race-${i}`,
          },
          body: JSON.stringify({
            email: `flashuser${i}@example.com`,
            game_uid: `UID${1000 + i}`,
            payment_method: 'PROMPTPAY',
            items: [{ sku: 'FLASH-SKIN-01', qty: 1 }],
          }),
        })
      )
    );

    const created = responses.filter((r) => r.status === 201).length;
    const outOfStock = responses.filter((r) => r.status === 409).length;
    expect(created).toBe(100);
    expect(outOfStock).toBe(50);

    const prod = await pool.query(`SELECT stock FROM products WHERE sku = 'FLASH-SKIN-01'`);
    expect(prod.rows[0].stock).toBe(0);
  });

  it('Invariant #2 (No Double Top-Up): 5 concurrent duplicate webhooks top up game exactly once', async () => {
    const ordRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'dup-topup-ord' },
      body: JSON.stringify({
        email: 'topup@example.com',
        game_uid: 'GAME8888',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    const ord = (await ordRes.json()) as { id: string; total_satang: number };

    const payload = {
      event_id: 'evt_concurrent_5x',
      type: 'payment.succeeded' as const,
      order_id: ord.id,
      amount_satang: ord.total_satang,
      currency: 'THB' as const,
      occurred_at: new Date().toISOString(),
    };

    const whResults = await Promise.all(Array.from({ length: 5 }, () => sendSignedWebhook(payload)));
    expect(whResults.every((r) => r.status === 200)).toBe(true);

    await waitUntil(async () => {
      const r = await pool.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
      return r.rows[0]?.status === 'COMPLETED';
    });

    const statsRes = await fetch(`${MOCK_GAME_BASE}/stats`);
    const stats = (await statsRes.json()) as { duplicate_count: number; by_reference: Record<string, number> };
    expect(stats.duplicate_count).toBe(0);
    expect(stats.by_reference[`TOPUP-${ord.id}`]).toBe(1);
  });

  it('Invariant #3 (No Over-Refund): 5 concurrent full-refund requests from finance only succeed once', async () => {
    const ordRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'refund-race-ord' },
      body: JSON.stringify({
        email: 'refund@example.com',
        game_uid: 'GAME7777',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    const ord = (await ordRes.json()) as { id: string; total_satang: number };

    await sendSignedWebhook({
      event_id: 'evt_paid_for_refund',
      type: 'payment.succeeded',
      order_id: ord.id,
      amount_satang: ord.total_satang,
      currency: 'THB',
      occurred_at: new Date().toISOString(),
    });
    await waitUntil(async () => {
      const r = await pool.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
      return r.rows[0]?.status === 'COMPLETED';
    });

    const { cookie, csrfToken } = await adminLogin('finance@inblackm.local');

    // ยิง Refund เต็มจำนวนพร้อมกัน 5 ครั้งด้วย Idempotency-Key ต่างกัน (จำลอง Finance หลายคนกดพร้อมกัน)
    const refundResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        fetch(`${API_BASE}/api/v1/admin/orders/${ord.id}/refund`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `ref-race-${i}`,
            Cookie: cookie,
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({ amount_satang: ord.total_satang, reason: `race-${i}` }),
        })
      )
    );

    expect(refundResults.filter((r) => r.status === 200).length).toBe(1);
    expect(refundResults.filter((r) => r.status === 409).length).toBe(4);

    const dbOrd = await pool.query(`SELECT status, total_satang, refunded_satang FROM orders WHERE id = $1`, [ord.id]);
    expect(dbOrd.rows[0].status).toBe('REFUNDED');
    expect(Number(dbOrd.rows[0].refunded_satang)).toBe(Number(dbOrd.rows[0].total_satang));
  });

  it('Invariant #4 (Voucher Limits): SAVE10 max 10 global uses and max 1 per email under concurrency', async () => {
    // 1. ยิง 10 ครั้งพร้อมกันด้วยอีเมลเดียวกัน -> ต้องผ่านแค่ 1 ครั้ง
    const sameEmailRes = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        fetch(`${API_BASE}/api/v1/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `v-same-${i}` },
          body: JSON.stringify({
            email: 'greedy@example.com',
            game_uid: 'UID9000',
            payment_method: 'PROMPTPAY',
            voucher_code: 'SAVE10',
            items: [{ sku: 'DIAMOND-1000', qty: 1 }],
          }),
        })
      )
    );
    expect(sameEmailRes.filter((r) => r.status === 201).length).toBe(1);

    // 2. ยิงอีก 25 อีเมลต่างกันพร้อมกัน -> รวมกับด้านบนต้องใช้ SAVE10 ได้ไม่เกิน 10 ครั้งทั้งระบบ
    const globalRes = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        fetch(`${API_BASE}/api/v1/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `v-global-${i}` },
          body: JSON.stringify({
            email: `voucheruser${i}@example.com`,
            game_uid: `UID91${i}`,
            payment_method: 'PROMPTPAY',
            voucher_code: 'SAVE10',
            items: [{ sku: 'DIAMOND-1000', qty: 1 }],
          }),
        })
      )
    );
    expect(globalRes.filter((r) => r.status === 201).length).toBe(9);

    const vRow = await pool.query(`SELECT used_count FROM vouchers WHERE code = 'SAVE10'`);
    expect(vRow.rows[0].used_count).toBe(10);
  });

  it('Idempotency 20x Concurrent: identical key+body creates 1 order and returns byte-identical body', async () => {
    const body = JSON.stringify({
      email: 'idem20@example.com',
      game_uid: 'UID2020',
      payment_method: 'PROMPTPAY',
      items: [{ sku: 'DIAMOND-1000', qty: 1 }],
    });

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        fetch(`${API_BASE}/api/v1/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'same-key-20x' },
          body,
        })
      )
    );

    const bodies = await Promise.all(responses.map((r) => r.text()));
    expect(responses.every((r) => r.status === 201)).toBe(true);
    expect(new Set(bodies).size).toBe(1);

    const cnt = await pool.query(`SELECT COUNT(*)::int AS c FROM orders WHERE email = 'idem20@example.com'`);
    expect(cnt.rows[0].c).toBe(1);
  });
});