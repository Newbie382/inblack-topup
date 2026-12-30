import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll } from 'vitest';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { API_BASE, resetTestEnv } from '../helpers';

const openapiPath = path.resolve(__dirname, '../../openapi.yaml');
const openapiDoc = YAML.parse(fs.readFileSync(openapiPath, 'utf8'));

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(openapiDoc, 'openapi.yaml');

function validateSchema(ref: string, data: unknown): void {
  const validate = ajv.compile({ $ref: `openapi.yaml${ref}` });
  const valid = validate(data);
  if (!valid) {
    throw new Error(`OpenAPI schema validation failed for ${ref}: ${JSON.stringify(validate.errors)}`);
  }
}

beforeAll(async () => {
  await resetTestEnv();
});

describe('Contract: API Responses match openapi.yaml (OpenAPI 3.1)', () => {
  it('GET /api/v1/products matches Product[] schema', async () => {
    const res = await fetch(`${API_BASE}/api/v1/products`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as unknown[];
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBeGreaterThanOrEqual(4);
    for (const item of data) {
      validateSchema('#/components/schemas/Product', item);
    }
  });

  it('POST /api/v1/orders matches CreateOrderResponse schema', async () => {
    const res = await fetch(`${API_BASE}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'contract-ord-1' },
      body: JSON.stringify({
        email: 'contract@example.com',
        game_uid: 'GAME9999',
        payment_method: 'PROMPTPAY',
        items: [{ sku: 'DIAMOND-1000', qty: 1 }],
      }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    validateSchema('#/components/schemas/CreateOrderResponse', data);
  });

  it('404 and 400 errors match RFC 9457 ProblemDetails schema', async () => {
    const res404 = await fetch(`${API_BASE}/api/v1/products/does-not-exist`);
    expect(res404.status).toBe(404);
    expect(res404.headers.get('content-type')).toContain('application/problem+json');
    validateSchema('#/components/schemas/ProblemDetails', await res404.json());

    const res400 = await fetch(`${API_BASE}/api/v1/orders/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'ORD-2587965432159-458', email: 'a@b.com' }),
    });
    expect(res400.status).toBe(400);
    expect(res400.headers.get('content-type')).toContain('application/problem+json');
    validateSchema('#/components/schemas/ProblemDetails', await res400.json());
  });
});