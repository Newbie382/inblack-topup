import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { Request, Response } from 'express';

interface TopupRecord {
  topup_id: string;
  reference: string;
  game_uid: string;
  sku: string;
  qty: number;
  fulfilled_at: string;
}

interface PersistedState {
  byReference: Record<string, TopupRecord[]>;
}

const DATA_FILE = process.env.MOCK_GAME_DATA_FILE || '/tmp/mock-game-state.json';

function asString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function loadState(): PersistedState {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as PersistedState;
    }
  } catch {
    // ถ้าไฟล์เสียหายให้เริ่ม state ใหม่
  }
  return { byReference: {} };
}

function saveState(state: PersistedState): void {
  const dir = path.dirname(DATA_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

let state: PersistedState = loadState();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logJson(level: 'info' | 'warn' | 'error', data: Record<string, unknown>): void {
  console.log(JSON.stringify({
    service: 'mock-game',
    level,
    timestamp: new Date().toISOString(),
    ...data,
  }));
}

function readRate(envName: string): number {
  const v = Number(process.env[envName] || '0');
  if (Number.isNaN(v) || v < 0) return 0;
  return v > 1 ? 1 : v;
}

const app = express();
app.use(express.json());

// ส่งต่อ request_id สำหรับ tracing ข้าม service
app.use((req, res, next) => {
  const reqId = asString(req.headers['x-request-id']) || crypto.randomUUID();
  req.headers['x-request-id'] = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
});

app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'mock-game' });
});

// POST /topups — ตั้งใจไม่ทำ idempotency ตามสเปก (ยิงซ้ำ = เติมซ้ำ)
app.post('/topups', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  const { reference, game_uid, sku, qty } = req.body as {
    reference?: string;
    game_uid?: string;
    sku?: string;
    qty?: number;
  };

  if (!reference || !game_uid || !sku || typeof qty !== 'number' || !Number.isInteger(qty) || qty <= 0) {
    res.status(400).json({ code: 'INVALID_TOPUP_REQUEST', message: 'reference, game_uid, sku and positive integer qty are required' });
    return;
  }

  const latencyMs = Math.max(0, Number(process.env.LATENCY_MS || '50') || 0);
  if (latencyMs > 0) await sleep(latencyMs);

  const failRate = readRate('FAIL_RATE');
  const timeoutRate = readRate('TIMEOUT_RATE');
  const successButTimeoutRate = readRate('SUCCESS_BUT_TIMEOUT_RATE');
  const hangMs = Math.max(1000, Number(process.env.TIMEOUT_HANG_MS || '65000') || 65000);

  const roll = Math.random();

  // 1. FAIL_RATE: ตอบ 5xx และ "ไม่ได้" เติม
  if (roll < failRate) {
    logJson('warn', { request_id: reqId, event: 'simulated_5xx', reference });
    res.status(503).json({ code: 'UPSTREAM_UNAVAILABLE', message: 'Simulated game server error' });
    return;
  }

  // 2. TIMEOUT_RATE: ค้างจน client timeout และ "ไม่ได้" เติม
  if (roll < failRate + timeoutRate) {
    logJson('warn', { request_id: reqId, event: 'simulated_timeout_no_fulfill', reference });
    await sleep(hangMs);
    if (!res.headersSent) res.status(504).json({ code: 'GATEWAY_TIMEOUT' });
    return;
  }

  // ทำการเติมเกมจริง (จงใจเพิ่มซ้ำทุกครั้งที่ถูกเรียก เพื่อพิสูจน์ฝั่ง worker)
  const record: TopupRecord = {
    topup_id: `topup_${crypto.randomBytes(8).toString('hex')}`,
    reference,
    game_uid,
    sku,
    qty,
    fulfilled_at: new Date().toISOString(),
  };

  if (!state.byReference[reference]) {
    state.byReference[reference] = [];
  }
  state.byReference[reference].push(record);
  saveState(state);

  const count = state.byReference[reference].length;

  // 3. SUCCESS_BUT_TIMEOUT_RATE: เติมสำเร็จแล้ว แต่ค้างจน client timeout
  if (roll < failRate + timeoutRate + successButTimeoutRate) {
    logJson('warn', { request_id: reqId, event: 'simulated_success_but_timeout', reference, count });
    await sleep(hangMs);
    if (!res.headersSent) res.status(504).json({ code: 'GATEWAY_TIMEOUT_AFTER_SUCCESS' });
    return;
  }

  logJson('info', { request_id: reqId, event: 'topup_fulfilled', reference, count });
  res.status(200).json({
    reference,
    status: 'COMPLETED',
    topup_id: record.topup_id,
    fulfilled_count: count,
    fulfilled_at: record.fulfilled_at,
  });
});

// GET /topups/:reference — ใช้เช็กสถานะก่อนยิง POST และใช้ reconcile
app.get('/topups/:reference', async (req: Request, res: Response) => {
  const latencyMs = Math.max(0, Number(process.env.LATENCY_MS || '50') || 0);
  if (latencyMs > 0) await sleep(Math.min(latencyMs, 200));

  const reference = asString(req.params.reference);
  const records = state.byReference[reference] || [];
  if (records.length === 0) {
    res.status(404).json({ reference, status: 'NOT_FOUND', count: 0 });
    return;
  }

  res.status(200).json({
    reference,
    status: 'COMPLETED',
    count: records.length,
    records,
  });
});

// GET /stats — คืนจำนวนครั้งที่เติมสำเร็จต่อ reference
app.get('/stats', (_req: Request, res: Response) => {
  const byReferenceCount: Record<string, number> = {};
  const duplicates: string[] = [];
  let totalFulfillments = 0;

  for (const [ref, records] of Object.entries(state.byReference)) {
    byReferenceCount[ref] = records.length;
    totalFulfillments += records.length;
    if (records.length > 1) duplicates.push(ref);
  }

  res.json({
    total_references: Object.keys(byReferenceCount).length,
    total_fulfillments: totalFulfillments,
    duplicate_count: duplicates.length,
    duplicate_references: duplicates,
    by_reference: byReferenceCount,
  });
});

// POST /_test/reset — ล้างสถานะ mock-game เฉพาะตอน APP_ENV=test
app.post('/_test/reset', (_req: Request, res: Response) => {
  if (process.env.APP_ENV !== 'test') {
    res.status(404).json({ code: 'NOT_FOUND' });
    return;
  }
  state = { byReference: {} };
  saveState(state);
  res.json({ reset: true });
});

const port = Number(process.env.PORT || 4002);
app.listen(port, () => {
  logJson('info', { msg: `mock-game listening on port ${port}` });
});