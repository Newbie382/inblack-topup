import { PoolClient } from 'pg';

export async function resetAndSeedDatabase(client: PoolClient): Promise<void> {
  await client.query(`SET LOCAL lock_timeout = '2000ms'`);

  await client.query(`
    TRUNCATE TABLE
      orders,
      products,
      vouchers,
      order_items,
      order_events,
      fulfillments,
      processed_webhooks,
      idempotency_keys,
      audit_logs,
      admin_users
    RESTART IDENTITY CASCADE;
  `);

  await client.query(`
    INSERT INTO products (sku, slug, name, price_satang, stock, max_per_order, max_per_email, is_active) VALUES
    ('DIAMOND-1000',  'diamond-1000',  '1,000 Diamonds',            34900,  NULL, NULL, NULL, TRUE),
    ('DIAMOND-5000',  'diamond-5000',  '5,000 Diamonds',            159000, NULL, NULL, NULL, TRUE),
    ('MONTHLY-PASS',  'monthly-pass',  'Monthly Pass',              17900,  NULL, 1,    NULL, TRUE),
    ('FLASH-SKIN-01', 'flash-skin-01', 'Limited Skin (Flash Sale)', 9900,   100,  NULL, 2,    TRUE);
  `);

  await client.query(`
    INSERT INTO vouchers (code, type, value, max_discount_satang, min_subtotal_satang, max_total_uses, used_count, max_per_email, is_active) VALUES
    ('SAVE10', 'PERCENT', 10,   5000, 20000, 10,   0, 1,    TRUE),
    ('FLAT20', 'FLAT',    2000, NULL, 10000, NULL, 0, NULL, TRUE);
  `);

  await client.query(`
    INSERT INTO admin_users (email, password_hash, role) VALUES
    ('viewer@inblackm.local',     crypt('Password123!', gen_salt('bf', 10)), 'viewer'),
    ('support@inblackm.local',    crypt('Password123!', gen_salt('bf', 10)), 'support'),
    ('finance@inblackm.local',    crypt('Password123!', gen_salt('bf', 10)), 'finance'),
    ('superadmin@inblackm.local', crypt('Password123!', gen_salt('bf', 10)), 'superadmin');
  `);
}