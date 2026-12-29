CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE products (
    sku VARCHAR(64) PRIMARY KEY,
    slug VARCHAR(128) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    price_satang BIGINT NOT NULL CHECK (price_satang >= 0),
    stock INTEGER CHECK (stock IS NULL OR stock >= 0), -- NULL = ไม่จำกัด
    max_per_order INTEGER CHECK (max_per_order IS NULL OR max_per_order > 0),
    max_per_email INTEGER CHECK (max_per_email IS NULL OR max_per_email > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE vouchers (
    code VARCHAR(64) PRIMARY KEY,
    type VARCHAR(16) NOT NULL CHECK (type IN ('PERCENT', 'FLAT')),
    value INTEGER NOT NULL CHECK (value > 0),
    max_discount_satang BIGINT CHECK (max_discount_satang IS NULL OR max_discount_satang >= 0),
    min_subtotal_satang BIGINT NOT NULL DEFAULT 0 CHECK (min_subtotal_satang >= 0),
    max_total_uses INTEGER CHECK (max_total_uses IS NULL OR max_total_uses > 0),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (
        used_count >= 0 AND (max_total_uses IS NULL OR used_count <= max_total_uses)
    ),
    max_per_email INTEGER CHECK (max_per_email IS NULL OR max_per_email > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE orders (
    id VARCHAR(32) PRIMARY KEY, -- ORD-XXXXXXXXXXXXX-CCC
    email VARCHAR(255) NOT NULL,
    game_uid VARCHAR(128) NOT NULL,
    payment_method VARCHAR(32) NOT NULL CHECK (payment_method IN ('PROMPTPAY', 'TRUEMONEY', 'CARD')),
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING_PAYMENT',
    subtotal_satang BIGINT NOT NULL CHECK (subtotal_satang >= 0),
    discount_satang BIGINT NOT NULL DEFAULT 0 CHECK (discount_satang >= 0),
    net_satang BIGINT NOT NULL CHECK (net_satang >= 0),
    fee_satang BIGINT NOT NULL CHECK (fee_satang >= 0),
    total_satang BIGINT NOT NULL CHECK (total_satang >= 0),
    vat_satang BIGINT NOT NULL CHECK (vat_satang >= 0),
    refunded_satang BIGINT NOT NULL DEFAULT 0 CHECK (refunded_satang >= 0 AND refunded_satang <= total_satang),
    voucher_code VARCHAR(64) REFERENCES vouchers(code),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_items (
    id BIGSERIAL PRIMARY KEY,
    order_id VARCHAR(32) NOT NULL REFERENCES orders(id),
    sku VARCHAR(64) NOT NULL REFERENCES products(sku),
    product_name VARCHAR(255) NOT NULL,
    unit_price_satang BIGINT NOT NULL CHECK (unit_price_satang >= 0),
    qty INTEGER NOT NULL CHECK (qty > 0)
);

CREATE TABLE order_events (
    id BIGSERIAL PRIMARY KEY,
    order_id VARCHAR(32) NOT NULL REFERENCES orders(id),
    from_status VARCHAR(32),
    to_status VARCHAR(32) NOT NULL,
    actor VARCHAR(128) NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE processed_webhooks (
    event_id VARCHAR(128) PRIMARY KEY,
    order_id VARCHAR(32) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    amount_satang BIGINT NOT NULL CHECK (amount_satang >= 0),
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- เก็บ response_body เป็น TEXT เพื่อคืน JSON เหมือนเดิมทุกไบต์ (ไม่โดน JSONB จัดเรียง key ใหม่)
CREATE TABLE idempotency_keys (
    key VARCHAR(128) PRIMARY KEY,
    request_hash VARCHAR(64) NOT NULL,
    response_status INTEGER NOT NULL,
    response_body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fulfillments (
    order_id VARCHAR(32) PRIMARY KEY REFERENCES orders(id),
    reference VARCHAR(128) UNIQUE NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_attempt_at TIMESTAMPTZ
);

CREATE TABLE admin_users (
    id BIGSERIAL PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('viewer', 'support', 'finance', 'superadmin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_email VARCHAR(255) NOT NULL,
    actor_role VARCHAR(32) NOT NULL,
    action VARCHAR(64) NOT NULL,
    target_type VARCHAR(64) NOT NULL,
    target_id VARCHAR(128) NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes สำหรับ Cursor Pagination และ Search บนข้อมูล 100,000 แถว (p95 < 200ms)
CREATE INDEX idx_orders_created_id ON orders (created_at DESC, id DESC);
CREATE INDEX idx_orders_status_created_id ON orders (status, created_at DESC, id DESC);
CREATE INDEX idx_orders_lower_email ON orders (LOWER(email));
CREATE INDEX idx_orders_id_trgm ON orders USING gin (id gin_trgm_ops);
CREATE INDEX idx_orders_email_trgm ON orders USING gin (email gin_trgm_ops);
CREATE INDEX idx_orders_game_uid_trgm ON orders USING gin (game_uid gin_trgm_ops);
CREATE INDEX idx_order_items_order_sku ON order_items (order_id, sku);
CREATE INDEX idx_order_events_order_id ON order_events (order_id, id ASC);
CREATE INDEX idx_audit_logs_created ON audit_logs (created_at DESC, id DESC);

-- บังคับ State Machine ระดับฐานข้อมูล (ข้อ 5.3)
CREATE OR REPLACE FUNCTION enforce_order_state_transition()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.status = NEW.status THEN
        RETURN NEW;
    END IF;

    IF (OLD.status = 'PENDING_PAYMENT' AND NEW.status IN ('PAID', 'EXPIRED', 'PAYMENT_FAILED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'PAID' AND NEW.status IN ('IN_QUEUE', 'REFUNDED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'IN_QUEUE' AND NEW.status IN ('IN_PROGRESS', 'NEEDS_REVIEW'))
    OR (OLD.status = 'IN_PROGRESS' AND NEW.status IN ('COMPLETED', 'FAILED', 'IN_QUEUE', 'NEEDS_REVIEW'))
    OR (OLD.status = 'COMPLETED' AND NEW.status IN ('REFUNDED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'EXPIRED' AND NEW.status IN ('PAID', 'REFUNDED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'FAILED' AND NEW.status IN ('REFUNDED', 'IN_QUEUE', 'NEEDS_REVIEW'))
    OR (OLD.status = 'PAYMENT_FAILED' AND NEW.status IN ('NEEDS_REVIEW'))
    OR (OLD.status = 'REFUNDED' AND NEW.status IN ('NEEDS_REVIEW'))
    OR (OLD.status = 'NEEDS_REVIEW' AND NEW.status IN ('IN_QUEUE', 'REFUNDED', 'COMPLETED')) THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'INVALID_TRANSITION: cannot transition order from % to %', OLD.status, NEW.status
        USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_enforce_order_state_transition
BEFORE UPDATE OF status ON orders
FOR EACH ROW
EXECUTE FUNCTION enforce_order_state_transition();

-- บังคับ order_events เป็น Append-only ที่ระดับฐานข้อมูล (ห้ามแก้ไขหรือลบ)
CREATE OR REPLACE FUNCTION prevent_order_events_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: order_events cannot be updated or deleted'
        USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_order_events_append_only
BEFORE UPDATE OR DELETE ON order_events
FOR EACH ROW
EXECUTE FUNCTION prevent_order_events_mutation();