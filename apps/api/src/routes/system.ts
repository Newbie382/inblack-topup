import { Router, Request, Response, NextFunction } from 'express';
import client from 'prom-client';
import { pool, withTransaction } from '../lib/db';
import { redis, fulfillmentQueue } from '../lib/redis';
import { resetAndSeedDatabase } from '../lib/seed';
import { asString } from '../lib/http';
import { logJson } from '../lib/logger';

export const systemRouter = Router();

client.collectDefaultMetrics();

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency histogram',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.2, 0.5, 1, 2],
});

const ALL_ORDER_STATUSES = [
  'PENDING_PAYMENT',
  'PAID',
  'IN_QUEUE',
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
  'PAYMENT_FAILED',
  'EXPIRED',
  'REFUNDED',
  'NEEDS_REVIEW',
] as const;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resetMockService(url: string, name: string, requestId: string): Promise<'ok' | 'failed'> {
  try {
    const resp = await fetch(`${url}/_test/reset`, {
      method: 'POST',
      headers: { 'X-Request-Id': requestId },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      logJson('warn', {
        service: 'api',
        request_id: requestId,
        event: 'test_reset_mock_failed',
        target: name,
        status: resp.status,
      });
      return 'failed';
    }
    return 'ok';
  } catch (err) {
    logJson('warn', {
      service: 'api',
      request_id: requestId,
      event: 'test_reset_mock_error',
      target: name,
      error: String(err),
    });
    return 'failed';
  }
}

systemRouter.get('/healthz', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

systemRouter.get('/readyz', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  const [pgResult, redisResult] = await Promise.allSettled([
    withTimeout(pool.query('SELECT 1'), 2000, 'postgres'),
    withTimeout(
      redis.ping().then((pong) => {
        if (pong !== 'PONG') throw new Error(`Unexpected redis ping response: ${pong}`);
      }),
      2000,
      'redis'
    ),
  ]);

  const pgOk = pgResult.status === 'fulfilled';
  const redisOk = redisResult.status === 'fulfilled';

  if (pgOk && redisOk) {
    res.json({
      status: 'ready',
      checks: { postgres: 'ok', redis: 'ok' },
    });
    return;
  }

  logJson('warn', {
    service: 'api',
    request_id: reqId,
    event: 'readiness_check_failed',
    postgres: pgOk ? 'ok' : String(pgResult.reason),
    redis: redisOk ? 'ok' : String(redisResult.reason),
  });

  res.status(503).json({
    status: 'not_ready',
    checks: {
      postgres: pgOk ? 'ok' : 'down',
      redis: redisOk ? 'ok' : 'down',
    },
  });
});

systemRouter.get('/metrics', async (req: Request, res: Response) => {
  const reqId = asString(req.headers['x-request-id']);
  try {
    const [counts, statusRes, retryRes] = await Promise.all([
      fulfillmentQueue.getJobCounts('waiting', 'active', 'failed', 'delayed'),
      pool.query<{ status: string; cnt: number }>(
        `SELECT status, COUNT(*)::int AS cnt FROM orders GROUP BY status`
      ),
      pool.query<{ total_retries: number }>(
        `SELECT COALESCE(SUM(GREATEST(attempts - 1, 0)), 0)::int AS total_retries FROM fulfillments`
      ),
    ]);

    const statusCountMap = new Map<string, number>(
      ALL_ORDER_STATUSES.map((st) => [st, 0])
    );
    for (const row of statusRes.rows) {
      statusCountMap.set(row.status, row.cnt);
    }

    const baseMetrics = await client.register.metrics();
    const statusLines = Array.from(statusCountMap.entries()).map(
      ([status, cnt]) => `inblack_orders_by_status{status="${status.replace(/"/g, '')}"} ${cnt}`
    );

    const custom = [
      '# HELP inblack_orders_by_status Number of orders grouped by current status',
      '# TYPE inblack_orders_by_status gauge',
      ...statusLines,
      '# HELP inblack_queue_waiting Number of waiting jobs in fulfillment queue',
      '# TYPE inblack_queue_waiting gauge',
      `inblack_queue_waiting ${counts.waiting || 0}`,
      '# HELP inblack_queue_active Number of active jobs in fulfillment queue',
      '# TYPE inblack_queue_active gauge',
      `inblack_queue_active ${counts.active || 0}`,
      '# HELP inblack_queue_delayed Number of delayed jobs in fulfillment queue',
      '# TYPE inblack_queue_delayed gauge',
      `inblack_queue_delayed ${counts.delayed || 0}`,
      '# HELP inblack_queue_dlq_failed Number of permanently failed jobs in fulfillment DLQ',
      '# TYPE inblack_queue_dlq_failed gauge',
      `inblack_queue_dlq_failed ${counts.failed || 0}`,
      '# HELP inblack_fulfillment_retries_total Total fulfillment retry attempts across all orders',
      '# TYPE inblack_fulfillment_retries_total gauge',
      `inblack_fulfillment_retries_total ${retryRes.rows[0]?.total_retries ?? 0}`,
    ].join('\n');

    res.setHeader('Content-Type', client.register.contentType);
    res.send(`${baseMetrics.trimEnd()}\n${custom}\n`);
  } catch (err) {
    logJson('error', {
      service: 'api',
      request_id: reqId,
      event: 'metrics_scrape_failed',
      error: String(err),
    });
    res.status(500).type('text/plain').send('metrics unavailable\n');
  }
});

const RETRYABLE_PG_CODES = new Set(['40P01', '55P03', '40001']);

async function runResetTransactionWithRetry(requestId: string, maxAttempts = 5): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await withTransaction(async (txClient) => {
        await resetAndSeedDatabase(txClient);
      });
      return;
    } catch (err: unknown) {
      const pgErr = err as { code?: string; message?: string };
      const isRetryable = typeof pgErr?.code === 'string' && RETRYABLE_PG_CODES.has(pgErr.code);

      logJson('warn', {
        service: 'api',
        request_id: requestId,
        event: 'test_reset_db_attempt_failed',
        attempt,
        pg_code: pgErr?.code ?? 'unknown',
        error: pgErr?.message ?? String(err),
      });

      if (!isRetryable || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
}

systemRouter.post('/api/v1/_test/reset', async (req: Request, res: Response, next: NextFunction) => {
  if (process.env.APP_ENV !== 'test') {
    res.status(404).type('application/problem+json').json({
      type: 'https://inblackm.local/errors/NOT_FOUND',
      title: 'Not Found',
      status: 404,
      code: 'NOT_FOUND',
      detail: 'Test reset endpoint is disabled outside APP_ENV=test',
      instance: req.originalUrl,
    });
    return;
  }

  const reqId = asString(req.headers['x-request-id']);
  try {
    // หยุด webhook retry ที่อาจค้างจากเคสก่อนหน้า ก่อนเริ่ม TRUNCATE ตารางหลัก
    await resetMockService(process.env.MOCK_PAY_URL || 'http://mock-pay:4001', 'mock-pay', reqId);

    await runResetTransactionWithRetry(reqId);
    await redis.flushdb();

    const [gameStatus, payStatus] = await Promise.all([
      resetMockService(process.env.MOCK_GAME_URL || 'http://mock-game:4002', 'mock-game', reqId),
      resetMockService(process.env.MOCK_PAY_URL || 'http://mock-pay:4001', 'mock-pay', reqId),
    ]);

    logJson('info', {
      service: 'api',
      request_id: reqId,
      event: 'test_environment_reset',
      mocks: { game: gameStatus, pay: payStatus },
    });

    res.json({
      reset: true,
      mocks: { game: gameStatus, pay: payStatus },
    });
  } catch (err) {
    next(err);
  }
});