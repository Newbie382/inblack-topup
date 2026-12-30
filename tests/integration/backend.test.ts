import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { Pool } from 'pg';
import { API_BASE, DB_URL, adminLogin, resetTestEnv, sendSignedWebhook, waitUntil } from '../helpers';

const pool = new Pool({ connectionString: DB_URL });

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetTestEnv();
});

describe('Integration: DB State Machine & Append-only order_events', () => {
  it('enforces valid/invalid state transitions and blocks UPDATE/DELETE on order_events at DB level', async () => {
    const createRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sm-test-1' },
      body: JSON.stringify({
        email: 'sm@example.com',
        game_uid: 'GAME1001',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const ord = (await createRes.json()) as { id: string };

    // ห้ามข้ามจาก PENDING_PAYMENT ไป COMPLETED โดยตรง
    await expect(
      pool.query(`UPDATE orders SET status = 'COMPLETED' WHERE id = $1`, [ord.id])
    ).rejects.toThrow(/INVALID_TRANSITION/);

    // ห้าม UPDATE หรือ DELETE ตาราง order_events
    await expect(
      pool.query(`DELETE FROM order_events WHERE order_id = $1`, [ord.id])
    ).rejects.toThrow(/APPEND_ONLY_VIOLATION/);

    await expect(
      pool.query(`UPDATE order_events SET reason = 'hacked' WHERE order_id = $1`, [ord.id])
    ).rejects.toThrow(/APPEND_ONLY_VIOLATION/);

    // Transition ที่ถูกต้องต้องผ่าน: PENDING_PAYMENT -> PAID -> IN_QUEUE -> IN_PROGRESS -> COMPLETED -> REFUNDED
    for (const nextStatus of ['PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'REFUNDED']) {
      await pool.query(`UPDATE orders SET status = $1 WHERE id = $2`, [nextStatus, ord.id]);
    }
    // ห้ามย้อนจาก REFUNDED กลับ PENDING_PAYMENT
    await expect(
      pool.query(`UPDATE orders SET status = 'PENDING_PAYMENT' WHERE id = $1`, [ord.id])
    ).rejects.toThrow(/INVALID_TRANSITION/);
  });
});

describe('Integration: Idempotency, Price Snapshot & Webhooks', () => {
  it('returns byte-exact response on same Idempotency-Key and 422 on different body', async () => {
    const payload = {
      email: 'idem@example.com',
      game_uid: 'GAME2001',
      payment_method: 'PROMPTPAY',
      voucher_code: 'SAVE10',
      items: [{ sku: 'DIAMOND-5000', qty: 1 }],
    };

    const r1 = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-01' },
      body: JSON.stringify(payload),
    });
    const t1 = await r1.text();

    const r2 = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-01' },
      body: JSON.stringify(payload),
    });
    const t2 = await r2.text();

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(t2).toBe(t1);

    // Body ต่าง -> 422 IDEMPOTENCY_KEY_REUSED
    const r3 = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-key-01' },
      body: JSON.stringify({ ...payload, payment_method: 'CARD' }),
    });
    expect(r3.status).toBe(422);
    const err3 = (await r3.json()) as { code: string };
    expect(err3.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('rejects bad/expired webhook signature, handles wrong amount -> NEEDS_REVIEW and out-of-order payment.failed', async () => {
    const ordRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'wh-ord-1' },
      body: JSON.stringify({
        email: 'wh@example.com',
        game_uid: 'GAME3001',
        payment_method: 'CARD',
        voucher_code: 'SAVE10',
        items: [{ sku: 'DIAMOND-1000', qty: 2 }],
      }),
    });
    const ord = (await ordRes.json()) as { id: string; total_satang: number };
    expect(ord.total_satang).toBe(66980);

    // 1. Timestamp เกิน 300 วินาที -> 401
    const oldRes = await sendSignedWebhook(
      {
        event_id: 'evt_old_1',
        type: 'payment.succeeded',
        order_id: ord.id,
        amount_satang: ord.total_satang,
        currency: 'THB',
        occurred_at: new Date().toISOString(),
      },
      Math.floor(Date.now() / 1000) - 400
    );
    expect(oldRes.status).toBe(401);

    // 2. ลายเซ็นผิด -> 401
    const badSig = await fetch(`${API_BASE}/api/v1/webhooks/payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-IBM-Signature': 't=1700000000,v1=deadbeef' },
      body: JSON.stringify({ event_id: 'evt_bad', type: 'payment.succeeded', order_id: ord.id, amount_satang: ord.total_satang, currency: 'THB', occurred_at: new Date().toISOString() }),
    });
    expect(badSig.status).toBe(401);

    // 3. จ่ายสำเร็จ -> COMPLETED และหาก payment.failed ตามมาทีหลังต้องห้ามย้อนสถานะ
    const okWh = await sendSignedWebhook({
      event_id: 'evt_ok_1',
      type: 'payment.succeeded',
      order_id: ord.id,
      amount_satang: ord.total_satang,
      currency: 'THB',
      occurred_at: new Date().toISOString(),
    });
    expect(okWh.status).toBe(200);

    await waitUntil(async () => {
      const r = await pool.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
      return r.rows[0]?.status === 'COMPLETED';
    });

    const lateFail = await sendSignedWebhook({
      event_id: 'evt_late_fail_1',
      type: 'payment.failed',
      order_id: ord.id,
      amount_satang: ord.total_satang,
      currency: 'THB',
      occurred_at: new Date().toISOString(),
    });
    expect(lateFail.status).toBe(200);
    const afterFail = await pool.query(`SELECT status FROM orders WHERE id = $1`, [ord.id]);
    expect(afterFail.rows[0].status).toBe('COMPLETED');

    // 4. ยอดไม่ตรง -> NEEDS_REVIEW
    const ord2Res = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'wh-ord-2' },
      body: JSON.stringify({
        email: 'wh2@example.com',
        game_uid: 'GAME3002',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    const ord2 = (await ord2Res.json()) as { id: string; total_satang: number };

    const wrongAmt = await sendSignedWebhook({
      event_id: 'evt_wrong_amt',
      type: 'payment.succeeded',
      order_id: ord2.id,
      amount_satang: ord2.total_satang + 100,
      currency: 'THB',
      occurred_at: new Date().toISOString(),
    });
    expect(wrongAmt.status).toBe(200);
    const st2 = await pool.query(`SELECT status FROM orders WHERE id = $1`, [ord2.id]);
    expect(st2.rows[0].status).toBe('NEEDS_REVIEW');
  });

  it('handles payment.succeeded after EXPIRED: auto-refunds when stock is exhausted', async () => {
    const ordRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'exp-ord-1' },
      body: JSON.stringify({
        email: 'late@example.com',
        game_uid: 'GAME4001',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'FLASH-SKIN-01', qty: 1 }],
      }),
    });
    const ord = (await ordRes.json()) as { id: string; total_satang: number };

    // จำลองหมดอายุ + สินค้าหมดสต็อก (stock = 0)
    await pool.query(`UPDATE orders SET status = 'EXPIRED' WHERE id = $1`, [ord.id]);
    await pool.query(`UPDATE products SET stock = 0 WHERE sku = 'FLASH-SKIN-01'`);

    const wh = await sendSignedWebhook({
      event_id: 'evt_after_exp_nostock',
      type: 'payment.succeeded',
      order_id: ord.id,
      amount_satang: ord.total_satang,
      currency: 'THB',
      occurred_at: new Date().toISOString(),
    });
    expect(wh.status).toBe(200);

    const check = await pool.query(`SELECT status, refunded_satang FROM orders WHERE id = $1`, [ord.id]);
    expect(check.rows[0].status).toBe('REFUNDED');
    expect(Number(check.rows[0].refunded_satang)).toBe(ord.total_satang);
  });
});

describe('Integration: Security, Rate Limiting, SSE & Reconciliation', () => {
  it('enforces /orders/track rate limit (429 + Retry-After), security headers, and SSE Last-Event-ID replay', async () => {
    const ordRes = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sec-ord-1' },
      body: JSON.stringify({
        email: 'track@example.com',
        game_uid: 'GAME5001',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    const ord = (await ordRes.json()) as { id: string; total_satang: number };

    // ตรวจ Security Headers (ข้อ 8.4)
    const csp = ordRes.headers.get('content-security-policy') || '';
    const scriptDirective = csp.split(';').find((d) => d.trim().startsWith('script-src')) || '';
    expect(scriptDirective).toContain("'self'");
    expect(scriptDirective).not.toContain("'unsafe-inline'");
    expect(ordRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ordRes.headers.get('strict-transport-security')).toBeTruthy();
    expect(ordRes.headers.get('referrer-policy')).toBeTruthy();

    // ตรวจ Tracking + SSE Last-Event-ID
    const trackOk = await fetch(`${API_BASE}/api/v1/orders/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: ord.id, email: 'track@example.com' }),
    });
    expect(trackOk.status).toBe(200);
    const trackData = (await trackOk.json()) as { stream_token: string; events: Array<{ id: number }> };
    expect(trackData.stream_token).toBeTruthy();

    // จ่ายเงินเพื่อให้เกิด event ใหม่หลัง event แรก
    await sendSignedWebhook({
      event_id: 'evt_sse_1',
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

    // ขอ SSE โดยส่ง Last-Event-ID = event แรก -> ต้องได้รับเฉพาะ event ถัดไปครบไม่ซ้ำ
    const firstEvId = trackData.events[0].id;
    const ctrl = new AbortController();
    const sseRes = await fetch(`${API_BASE}/api/v1/orders/${ord.id}/events?token=${encodeURIComponent(trackData.stream_token)}`, {
      headers: { 'Last-Event-ID': String(firstEvId) },
      signal: ctrl.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let chunkText = '';
    while (!chunkText.includes('"COMPLETED"')) {
      const { value, done } = await reader.read();
      if (done) break;
      chunkText += decoder.decode(value, { stream: true });
    }
    ctrl.abort();
    expect(chunkText).toContain('"PAID"');
    expect(chunkText).toContain('"IN_QUEUE"');
    expect(chunkText).toContain('"IN_PROGRESS"');
    expect(chunkText).toContain('"COMPLETED"');
    expect(chunkText).not.toContain(`id: ${firstEvId}\n`);

    // ตรวจ Rate Limit ของ /orders/track (>5 ครั้ง/order_id -> 429 + Retry-After)
    let got429 = false;
    let retryAfter = '';
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${API_BASE}/api/v1/orders/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: ord.id, email: 'wrong@example.com' }),
      });
      if (r.status === 429) {
        got429 = true;
        retryAfter = r.headers.get('retry-after') || '';
        break;
      }
    }
    expect(got429).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('detects reconciliation discrepancies via CSV upload (finance role)', async () => {
    const { cookie, csrfToken } = await adminLogin('finance@inblackm.local');
    const csv = [
      'event_id,order_id,type,amount_satang,settled_at',
      'evt_ghost_1,ORD-2587965432159-229,payment.succeeded,34900,2026-12-30T00:00:00Z',
    ].join('\n');

    const res = await fetch(`${API_BASE}/api/v1/admin/reconciliation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv',
        Cookie: cookie,
        'X-CSRF-Token': csrfToken,
      },
      body: csv,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { summary: { provider_only: number } };
    expect(body.summary.provider_only).toBe(1);
  });
});