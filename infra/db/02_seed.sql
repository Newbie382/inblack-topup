-- 1. Seed สินค้าบังคับ 4 รายการ (ราคาหน่วยสตางค์จำนวนเต็ม 100%)
INSERT INTO products (sku, slug, name, price_satang, stock, max_per_order, max_per_email, is_active) VALUES
('DIAMOND-1000',  'diamond-1000',  '1,000 Diamonds',            34900,  NULL, NULL, NULL, TRUE),
('DIAMOND-5000',  'diamond-5000',  '5,000 Diamonds',            159000, NULL, NULL, NULL, TRUE),
('MONTHLY-PASS',  'monthly-pass',  'Monthly Pass',              17900,  NULL, 1,    NULL, TRUE),
('FLASH-SKIN-01', 'flash-skin-01', 'Limited Skin (Flash Sale)', 9900,   100,  NULL, 2,    TRUE)
ON CONFLICT (sku) DO UPDATE SET
    slug          = EXCLUDED.slug,
    name          = EXCLUDED.name,
    price_satang  = EXCLUDED.price_satang,
    stock         = EXCLUDED.stock,
    max_per_order = EXCLUDED.max_per_order,
    max_per_email = EXCLUDED.max_per_email,
    is_active     = TRUE,
    updated_at    = NOW();

-- 2. Seed โค้ดส่วนลดบังคับ 2 รายการ
INSERT INTO vouchers (code, type, value, max_discount_satang, min_subtotal_satang, max_total_uses, used_count, max_per_email, is_active) VALUES
('SAVE10', 'PERCENT', 10,   5000, 20000, 10,   0, 1,    TRUE),
('FLAT20', 'FLAT',    2000, NULL, 10000, NULL, 0, NULL, TRUE)
ON CONFLICT (code) DO UPDATE SET
    type                = EXCLUDED.type,
    value               = EXCLUDED.value,
    max_discount_satang = EXCLUDED.max_discount_satang,
    min_subtotal_satang = EXCLUDED.min_subtotal_satang,
    max_total_uses      = EXCLUDED.max_total_uses,
    used_count          = 0,
    max_per_email       = EXCLUDED.max_per_email,
    is_active           = TRUE;

-- 3. Seed ผู้ใช้ Admin ครบ 4 Roles (เก็บรหัสผ่านเป็น Bcrypt Hash จริงด้วย pgcrypto)
-- รหัสผ่านทดสอบสำหรับทุกบัญชี: Password123! (ต้องระบุไว้ใน README.md)
INSERT INTO admin_users (email, password_hash, role) VALUES
('viewer@inblackm.local',     crypt('Password123!', gen_salt('bf', 10)), 'viewer'),
('support@inblackm.local',    crypt('Password123!', gen_salt('bf', 10)), 'support'),
('finance@inblackm.local',    crypt('Password123!', gen_salt('bf', 10)), 'finance'),
('superadmin@inblackm.local', crypt('Password123!', gen_salt('bf', 10)), 'superadmin')
ON CONFLICT (email) DO UPDATE SET
    password_hash = EXCLUDED.password_hash,
    role          = EXCLUDED.role;