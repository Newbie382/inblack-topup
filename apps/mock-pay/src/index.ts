import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { Request, Response } from 'express';

type WebhookEventType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';

interface WebhookPayload {
  event_id: string;
  type: WebhookEventType;
  order_id: string;
  amount_satang: number;
  currency: 'THB';
  occurred_at: string;
}

interface SettlementEntry {
  event_id: string;
  order_id: string;
  type: WebhookEventType;
  amount_satang: number;
  settled_at: string;
}

const DATA_FILE = process.env.MOCK_PAY_DATA_FILE || '/tmp/mock-pay-state.json';

function loadSettlements(): SettlementEntry[] {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as SettlementEntry[];
    }
  } catch {
    // หากไฟล์เสียหายให้เริ่มใหม่
  }
  return [];
}

function saveSettlements(items: SettlementEntry[]): void {
  const dir = path.dirname(DATA_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(items), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

let settlements: SettlementEntry[] = loadSettlements();

const WEBHOOK_URL = process.env.WEBHOOK_TARGET_URL || 'http://proxy/api/v1/webhooks/payment';
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_test_inblackm_2026';
const WEBHOOK_RETRY_BASE_MS = Math.max(100, Number(process.env.WEBHOOK_RETRY_BASE_MS || '1000') || 1000);
const WEB_PUBLIC_URL = process.env.WEB_PUBLIC_URL || 'http://localhost';

function asString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSatangToBaht(amountSatang: number): string {
  const n = BigInt(amountSatang);
  const baht = (n / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const satang = (n % 100n).toString().padStart(2, '0');
  return `${baht}.${satang}`;
}

function logJson(level: 'info' | 'warn' | 'error', data: Record<string, unknown>): void {
  console.log(JSON.stringify({
    service: 'mock-pay',
    level,
    timestamp: new Date().toISOString(),
    ...data,
  }));
}

function signWebhook(rawBody: string, timestampSec: number): string {
  const digest = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSec},v1=${digest}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverWebhookWithRetry(payload: WebhookPayload, requestId: string): Promise<{ ok: boolean; status: number; attempts: number }> {
  const rawBody = JSON.stringify(payload);
  const maxAttempts = 8;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timestampSec = Math.floor(Date.now() / 1000);
    const sigHeader = signWebhook(rawBody, timestampSec);

    try {
      const resp = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-IBM-Signature': sigHeader,
          'X-Request-Id': requestId,
        },
        body: rawBody,
      });

      if (resp.status >= 200 && resp.status < 300) {
        logJson('info', { request_id: requestId, event: 'webhook_delivered', event_id: payload.event_id, order_id: payload.order_id, attempt, status: resp.status });
        return { ok: true, status: resp.status, attempts: attempt };
      }

      logJson('warn', { request_id: requestId, event: 'webhook_non_2xx', event_id: payload.event_id, attempt, status: resp.status });
      if (attempt === maxAttempts) {
        return { ok: false, status: resp.status, attempts: attempt };
      }
    } catch (err) {
      logJson('error', { request_id: requestId, event: 'webhook_network_error', event_id: payload.event_id, attempt, error: String(err) });
      if (attempt === maxAttempts) {
        return { ok: false, status: 0, attempts: attempt };
      }
    }

    const backoffMs = Math.min(WEBHOOK_RETRY_BASE_MS * (2 ** (attempt - 1)), 30_000);
    await sleep(backoffMs);
  }

  return { ok: false, status: 0, attempts: maxAttempts };
}

function makePayload(orderId: string, type: WebhookEventType, amountSatang: number, customEventId?: string): WebhookPayload {
  const nowIso = new Date().toISOString();
  return {
    event_id: customEventId || `evt_${crypto.randomBytes(10).toString('hex')}`,
    type,
    order_id: orderId,
    amount_satang: amountSatang,
    currency: 'THB',
    occurred_at: nowIso,
  };
}

function recordSettlement(payload: WebhookPayload): void {
  if (payload.type === 'payment.succeeded' || payload.type === 'payment.refunded') {
    if (!settlements.some((s) => s.event_id === payload.event_id)) {
      settlements.push({
        event_id: payload.event_id,
        order_id: payload.order_id,
        type: payload.type,
        amount_satang: payload.amount_satang,
        settled_at: payload.occurred_at,
      });
      saveSettlements(settlements);
    }
  }
}

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  const reqId = asString(req.headers['x-request-id']) || crypto.randomUUID();
  req.headers['x-request-id'] = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
});

app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'mock-pay' });
});

app.get('/checkout/:orderId', (req: Request, res: Response) => {
  const orderId = asString(req.params.orderId);
  const amountSatang = Number.parseInt(String(req.query.amount ?? '0'), 10);
  const returnUrl = typeof req.query.return_url === 'string'
    ? req.query.return_url
    : `${WEB_PUBLIC_URL}/th/tracking?order_id=${encodeURIComponent(orderId)}`;

  if (!orderId || !Number.isSafeInteger(amountSatang) || amountSatang <= 0) {
    res.status(400).send('Invalid orderId or amount (must be positive integer satang)');
    return;
  }

  const safeOrderId = escapeHtml(orderId);
  const safeReturnUrl = escapeHtml(returnUrl);
  const formattedBaht = formatSatangToBaht(amountSatang);

  res.type('html').send(`<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>InBlack Mock Payment Gateway</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 24px; }
    .card { max-width: 520px; margin: 24px auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    .meta { color: #94a3b8; font-size: 14px; margin-bottom: 20px; }
    .amount { font-size: 28px; font-weight: 700; color: #38bdf8; margin: 12px 0 20px; }
    form { margin: 10px 0; }
    button { width: 100%; padding: 12px 16px; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer; }
    .btn-ok { background: #16a34a; color: #fff; }
    .btn-fail { background: #dc2626; color: #fff; }
    .btn-warn { background: #d97706; color: #fff; }
    .btn-purple { background: #7c3aed; color: #fff; }
    .btn-slate { background: #475569; color: #fff; }
  </style>
</head>
<body>
  <main class="card">
    <h1>InBlack Mock Payment Gateway</h1>
    <div class="meta">Order ID: <strong>${safeOrderId}</strong></div>
    <div class="amount">฿${formattedBaht} <small style="font-size:13px;color:#94a3b8;">(${amountSatang} satang)</small></div>

    <form method="POST" action="/checkout/${encodeURIComponent(orderId)}/action">
      <input type="hidden" name="amount_satang" value="${amountSatang}" />
      <input type="hidden" name="return_url" value="${safeReturnUrl}" />
      <input type="hidden" name="scenario" value="succeed" />
      <button class="btn-ok" type="submit">1. จ่ายสำเร็จ (payment.succeeded)</button>
    </form>

    <form method="POST" action="/checkout/${encodeURIComponent(orderId)}/action">
      <input type="hidden" name="amount_satang" value="${amountSatang}" />
      <input type="hidden" name="return_url" value="${safeReturnUrl}" />
      <input type="hidden" name="scenario" value="fail" />
      <button class="btn-fail" type="submit">2. จ่ายไม่สำเร็จ (payment.failed)</button>
    </form>

    <form method="POST" action="/checkout/${encodeURIComponent(orderId)}/action">
      <input type="hidden" name="amount_satang" value="${amountSatang}" />
      <input type="hidden" name="return_url" value="${safeReturnUrl}" />
      <input type="hidden" name="scenario" value="duplicate_5x" />
      <button class="btn-warn" type="submit">3. จ่ายสำเร็จแต่ส่ง webhook ×5 ครั้ง (พร้อมกัน)</button>
    </form>

    <form method="POST" action="/checkout/${encodeURIComponent(orderId)}/action">
      <input type="hidden" name="amount_satang" value="${amountSatang}" />
      <input type="hidden" name="return_url" value="${safeReturnUrl}" />
      <input type="hidden" name="scenario" value="delay_60s" />
      <button class="btn-purple" type="submit">4. จ่ายสำเร็จแต่ส่ง webhook ช้า 60 วินาที</button>
    </form>

    <form method="POST" action="/checkout/${encodeURIComponent(orderId)}/action">
      <input type="hidden" name="amount_satang" value="${amountSatang}" />
      <input type="hidden" name="return_url" value="${safeReturnUrl}" />
      <input type="hidden" name="scenario" value="wrong_amount" />
      <button class="btn-slate" type="submit">5. จ่ายยอดไม่ตรง (+100 สตางค์ → NEEDS_REVIEW)</button>
    </form>
  </main>
</body>
</html>`);
});

app.post('/checkout/:orderId/action', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  const orderId = asString(req.params.orderId);
  const amountSatang = Number.parseInt(String(req.body.amount_satang ?? '0'), 10);
  const scenario = String(req.body.scenario ?? 'succeed');
  const returnUrl = String(req.body.return_url ?? `${WEB_PUBLIC_URL}/th/tracking?order_id=${encodeURIComponent(orderId)}`);

  if (!orderId || !Number.isSafeInteger(amountSatang) || amountSatang <= 0) {
    res.status(400).send('Invalid orderId or amount_satang');
    return;
  }

  let message = '';

  if (scenario === 'succeed') {
    const payload = makePayload(orderId, 'payment.succeeded', amountSatang);
    recordSettlement(payload);
    await deliverWebhookWithRetry(payload, reqId);
    message = `ส่ง payment.succeeded (${payload.event_id}) เรียบร้อยแล้ว`;
  } else if (scenario === 'fail') {
    const payload = makePayload(orderId, 'payment.failed', amountSatang);
    await deliverWebhookWithRetry(payload, reqId);
    message = `ส่ง payment.failed (${payload.event_id}) เรียบร้อยแล้ว`;
  } else if (scenario === 'duplicate_5x') {
    const payload = makePayload(orderId, 'payment.succeeded', amountSatang);
    recordSettlement(payload);
    await Promise.all(Array.from({ length: 5 }, () => deliverWebhookWithRetry(payload, reqId)));
    message = `ส่ง payment.succeeded ซ้ำพร้อมกัน 5 ครั้ง (${payload.event_id}) เรียบร้อยแล้ว`;
  } else if (scenario === 'delay_60s') {
    const payload = makePayload(orderId, 'payment.succeeded', amountSatang);
    recordSettlement(payload);
    setTimeout(() => {
      deliverWebhookWithRetry(payload, reqId).catch((e) => logJson('error', { error: String(e) }));
    }, 60_000);
    message = `ตั้งเวลาส่ง payment.succeeded (${payload.event_id}) ในอีก 60 วินาทีข้างหน้าแล้ว`;
  } else if (scenario === 'wrong_amount') {
    const wrongAmount = amountSatang + 100;
    const payload = makePayload(orderId, 'payment.succeeded', wrongAmount);
    recordSettlement(payload);
    await deliverWebhookWithRetry(payload, reqId);
    message = `ส่ง payment.succeeded ยอดไม่ตรง (${wrongAmount} แทน ${amountSatang} สตางค์) เรียบร้อยแล้ว`;
  } else {
    res.status(400).send('Unknown scenario');
    return;
  }

  res.type('html').send(`<!doctype html>
<html lang="th">
<head><meta charset="utf-8" /><title>Payment Processed</title></head>
<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;padding:40px;text-align:center;">
  <h2>${escapeHtml(message)}</h2>
  <p><a href="${escapeHtml(returnUrl)}" style="color:#38bdf8;font-size:16px;">กลับไปหน้าติดตามสถานะออเดอร์ →</a></p>
</body>
</html>`);
});

app.post('/api/simulate', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  const { order_id, amount_satang, scenario } = req.body as {
    order_id?: string;
    amount_satang?: number;
    scenario?: 'succeed' | 'fail' | 'duplicate_5x' | 'delay_60s' | 'wrong_amount';
  };

  if (!order_id || typeof amount_satang !== 'number' || !Number.isSafeInteger(amount_satang) || amount_satang <= 0) {
    res.status(400).json({ code: 'INVALID_REQUEST' });
    return;
  }

  const chosen = scenario || 'succeed';
  if (chosen === 'duplicate_5x') {
    const payload = makePayload(order_id, 'payment.succeeded', amount_satang);
    recordSettlement(payload);
    const results = await Promise.all(Array.from({ length: 5 }, () => deliverWebhookWithRetry(payload, reqId)));
    res.json({ event_id: payload.event_id, results });
    return;
  }

  if (chosen === 'delay_60s') {
    const payload = makePayload(order_id, 'payment.succeeded', amount_satang);
    recordSettlement(payload);
    setTimeout(() => {
      deliverWebhookWithRetry(payload, reqId).catch((e) => logJson('error', { error: String(e) }));
    }, 60_000);
    res.status(202).json({ scheduled: true, delay_seconds: 60, event_id: payload.event_id });
    return;
  }

  const type: WebhookEventType = chosen === 'fail' ? 'payment.failed' : 'payment.succeeded';
  const amt = chosen === 'wrong_amount' ? amount_satang + 100 : amount_satang;
  const payload = makePayload(order_id, type, amt);
  recordSettlement(payload);
  const delivery = await deliverWebhookWithRetry(payload, reqId);
  res.json({ event_id: payload.event_id, delivery });
});

app.post('/refunds', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  const orderId = String(req.body?.orderId ?? req.body?.order_id ?? '');
  const amountSatang = Number(req.body?.amountSatang ?? req.body?.amount_satang);

  if (!orderId || !Number.isSafeInteger(amountSatang) || amountSatang <= 0) {
    res.status(400).json({ code: 'INVALID_REFUND_REQUEST' });
    return;
  }

  const payload = makePayload(orderId, 'payment.refunded', amountSatang);
  recordSettlement(payload);
  deliverWebhookWithRetry(payload, reqId).catch((e) => logJson('error', { error: String(e) }));

  res.status(202).json({ accepted: true, event_id: payload.event_id, order_id: orderId, amount_satang: amountSatang });
});

app.get('/settlement.csv', (_req: Request, res: Response) => {
  const header = 'event_id,order_id,type,amount_satang,settled_at';
  const lines = settlements.map((s) => `${s.event_id},${s.order_id},${s.type},${s.amount_satang},${s.settled_at}`);
  res.type('text/csv').send([header, ...lines].join('\n'));
});

app.post('/_test/reset', (_req: Request, res: Response) => {
  if (process.env.APP_ENV !== 'test') {
    res.status(404).json({ code: 'NOT_FOUND' });
    return;
  }
  settlements = [];
  saveSettlements(settlements);
  res.json({ reset: true });
});

const port = Number(process.env.PORT || 4001);
app.listen(port, () => {
  logJson('info', { msg: `mock-pay listening on port ${port}` });
});