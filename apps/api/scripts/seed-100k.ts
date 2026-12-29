import crypto from 'crypto';
import { Pool } from 'pg';

const TOTAL_ROWS = 100_000;
const BATCH_SIZE = 2_000;
// ไม่ใส่ PENDING_PAYMENT / IN_QUEUE / IN_PROGRESS เพื่อไม่ให้ Expiry Cron และ Stuck Recovery ทำงานรัว
const STATUSES = [
  'COMPLETED',
  'COMPLETED',
  'COMPLETED',
  'EXPIRED',
  'PAYMENT_FAILED',
  'REFUNDED',
  'FAILED',
  'NEEDS_REVIEW',
] as const;
const METHODS = ['PROMPTPAY', 'TRUEMONEY', 'CARD'] as const;
type PaymentMethod = (typeof METHODS)[number];

const UNIT_PRICE_SATANG = 34900n; // DIAMOND-1000 (฿349.00, stock ไม่จำกัด, ไม่จำกัดต่ออีเมล)

function makeOrderId(seen: Set<string>): string {
  while (true) {
    const num = crypto.randomInt(1_000_000_000_000, 10_000_000_000_000);
    const checksum = String(num % 997).padStart(3, '0');
    const id = `ORD-${num}-${checksum}`;
    if (!seen.has(id)) {
      seen.add(id);
      return id;
    }
  }
}

// คำนวณค่าธรรมเนียมเป็นจำนวนเต็มสตางค์ด้วย BigInt ตามข้อ 5.2
function calcFeeSatang(netSatang: bigint, method: PaymentMethod): bigint {
  if (method === 'PROMPTPAY') return 0n;
  if (method === 'TRUEMONEY') return (netSatang * 15n + 999n) / 1000n; // 1.5% ปัดขึ้น
  return (netSatang * 29n + 999n) / 1000n + 300n; // 2.9% ปัดขึ้น + ฿3.00
}

// คำนวณ VAT 7% รวมในราคา: total - round_half_up(total * 100 / 107) ด้วย BigInt 100%
function calcVatSatang(totalSatang: bigint): bigint {
  const numerator = totalSatang * 100n;
  const quotient = numerator / 107n;
  const remainder = numerator % 107n;
  const preVat = quotient + (remainder * 2n >= 107n ? 1n : 0n);
  return totalSatang - preVat;
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const pool = new Pool({
    connectionString:
      process.env.SEED_DATABASE_URL ||
      process.env.DATABASE_URL ||
      'postgres://inblack:inblack_pass@localhost:5433/inblack_db',
  });

  try {
    const existingRes = await pool.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM orders');
    const existingCount = existingRes.rows[0]?.cnt ?? 0;

    if (!force && existingCount >= TOTAL_ROWS) {
      console.log(`Orders already has ${existingCount.toLocaleString()} rows (>= ${TOTAL_ROWS.toLocaleString()}). Skipping. Use --force to insert another batch.`);
      return;
    }

    const startedAt = Date.now();
    const seen = new Set<string>();
    const nowMs = Date.now();
    let insertedTotal = 0;

    console.log(`Seeding ${TOTAL_ROWS.toLocaleString()} orders...`);

    for (let offset = 0; offset < TOTAL_ROWS; offset += BATCH_SIZE) {
      const count = Math.min(BATCH_SIZE, TOTAL_ROWS - offset);
      const values: unknown[] = [];
      const orderPlaceholders: string[] = [];

      const rowMeta = new Map<
        string,
        { status: string; createdAtIso: string }
      >();

      for (let i = 0; i < count; i++) {
        const idx = offset + i;
        const id = makeOrderId(seen);
        const email = `loadtest${idx % 20000}@example.com`;
        const gameUid = `UID-${100000 + (idx % 50000)}`;
        const method = METHODS[idx % METHODS.length];
        const status = STATUSES[idx % STATUSES.length];

        const subtotal = UNIT_PRICE_SATANG;
        const discount = 0n;
        const net = subtotal - discount;
        const fee = calcFeeSatang(net, method);
        const total = net + fee;
        const vat = calcVatSatang(total);
        const refunded = status === 'REFUNDED' ? total : 0n;

        const createdAt = new Date(nowMs - (idx + 1) * 30_000);
        const createdAtIso = createdAt.toISOString();
        const expiresAtIso = new Date(createdAt.getTime() + 900_000).toISOString();

        rowMeta.set(id, { status, createdAtIso });

        const base = i * 15;
        orderPlaceholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15})`
        );
        values.push(
          id, email, gameUid, method, status,
          subtotal.toString(), discount.toString(), net.toString(),
          fee.toString(), total.toString(), vat.toString(), refunded.toString(),
          expiresAtIso, createdAtIso, createdAtIso
        );
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const insertedRes = await client.query<{ id: string }>(
          `INSERT INTO orders (
             id, email, game_uid, payment_method, status,
             subtotal_satang, discount_satang, net_satang, fee_satang, total_satang, vat_satang, refunded_satang,
             expires_at, created_at, updated_at
           ) VALUES ${orderPlaceholders.join(',')}
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          values
        );

        const insertedIds = insertedRes.rows.map((r) => r.id);
        if (insertedIds.length > 0) {
          const itemValues: unknown[] = [];
          const itemPlaceholders: string[] = [];
          const eventValues: unknown[] = [];
          const eventPlaceholders: string[] = [];

          for (let j = 0; j < insertedIds.length; j++) {
            const oid = insertedIds[j];
            const meta = rowMeta.get(oid)!;

            const iBase = j * 5;
            itemPlaceholders.push(`($${iBase + 1}, $${iBase + 2}, $${iBase + 3}, $${iBase + 4}, $${iBase + 5})`);
            itemValues.push(oid, 'DIAMOND-1000', '1,000 Diamonds', UNIT_PRICE_SATANG.toString(), 1);

            const eBase = j * 5;
            eventPlaceholders.push(`($${eBase + 1}, NULL, $${eBase + 2}, $${eBase + 3}, $${eBase + 4}, $${eBase + 5})`);
            eventValues.push(oid, meta.status, 'seed-100k', 'Seeded historical order', meta.createdAtIso);
          }

          await client.query(
            `INSERT INTO order_items (order_id, sku, product_name, unit_price_satang, qty)
             VALUES ${itemPlaceholders.join(',')}`,
            itemValues
          );

          await client.query(
            `INSERT INTO order_events (order_id, from_status, to_status, actor, reason, created_at)
             VALUES ${eventPlaceholders.join(',')}`,
            eventValues
          );
        }

        await client.query('COMMIT');
        insertedTotal += insertedIds.length;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    await pool.query('ANALYZE orders; ANALYZE order_items; ANALYZE order_events;');
    console.log(`Done: inserted ${insertedTotal.toLocaleString()} orders in ${((Date.now() - startedAt) / 1000).toFixed(2)}s`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});