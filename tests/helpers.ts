import crypto from 'crypto';

export const API_BASE = process.env.TEST_API_BASE || 'http://localhost';
export const MOCK_GAME_BASE = process.env.TEST_MOCK_GAME_BASE || 'http://localhost:4002';
export const MOCK_PAY_BASE = process.env.TEST_MOCK_PAY_BASE || 'http://localhost:4001';
export const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_test_inblackm_2026';
export const DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.SEED_DATABASE_URL ||
  'postgres://inblack:inblack_pass@localhost:5433/inblack_db';

export async function resetTestEnv(): Promise<void> {
  let lastStatus = 0;
  let lastBody = '';

  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${API_BASE}/api/v1/_test/reset`, { method: 'POST' });
    if (res.status === 200) return;

    lastStatus = res.status;
    lastBody = await res.text();

    if (res.status === 404) {
      throw new Error(`/_test/reset failed (404): ${lastBody}. Ensure APP_ENV=test is enabled.`);
    }
    if (res.status < 500 || attempt === 3) {
      break;
    }
    await new Promise((r) => setTimeout(r, 250 * attempt));
  }

  throw new Error(`/_test/reset failed (${lastStatus}): ${lastBody}`);
}

export function signWebhook(rawBody: string, timestampSec = Math.floor(Date.now() / 1000)): string {
  const sig = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

export async function sendSignedWebhook(
  payload: {
    event_id: string;
    type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
    order_id: string;
    amount_satang: number;
    currency: 'THB';
    occurred_at: string;
  },
  overrideTimestampSec?: number
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  return fetch(`${API_BASE}/api/v1/webhooks/payment`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-IBM-Signature': signWebhook(rawBody, overrideTimestampSec),
    },
    body: rawBody,
  });
}

export async function adminLogin(email: string, password = 'Password123!'): Promise<{ cookie: string; csrfToken: string }> {
  const res = await fetch(`${API_BASE}/api/v1/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Admin login failed (${res.status}): ${await res.text()}`);
  }
  const setCookies = res.headers.getSetCookie();
  const sidCookie = setCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('inblack_sid='));
  if (!sidCookie) {
    throw new Error('Missing inblack_sid cookie from admin login');
  }
  const body = (await res.json()) as { csrf_token?: string; csrfToken?: string };
  return {
    cookie: sidCookie,
    csrfToken: body.csrf_token ?? body.csrfToken ?? '',
  };
}

export async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 15_000, intervalMs = 250): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}