import { PoolClient } from 'pg';
import { AppError } from '../lib/errors';

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'IN_QUEUE'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'EXPIRED'
  | 'PAYMENT_FAILED'
  | 'FAILED'
  | 'REFUNDED'
  | 'NEEDS_REVIEW';

// ต้องตรงกับ trigger enforce_order_state_transition ใน 01_schema.sql
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'EXPIRED', 'PAYMENT_FAILED', 'NEEDS_REVIEW'],
  PAID: ['IN_QUEUE', 'REFUNDED', 'NEEDS_REVIEW'],
  IN_QUEUE: ['IN_PROGRESS', 'NEEDS_REVIEW'],
  IN_PROGRESS: ['COMPLETED', 'FAILED', 'IN_QUEUE', 'NEEDS_REVIEW'],
  COMPLETED: ['REFUNDED', 'NEEDS_REVIEW'],
  EXPIRED: ['PAID', 'REFUNDED', 'NEEDS_REVIEW'], // payment.succeeded ที่มาหลัง EXPIRED
  PAYMENT_FAILED: ['NEEDS_REVIEW'],
  FAILED: ['REFUNDED', 'IN_QUEUE', 'NEEDS_REVIEW'], // admin retry หรือ refund
  REFUNDED: [], // สถานะสุดท้าย: ห้ามวนกลับไปเติมของหลังคืนเงิน
  NEEDS_REVIEW: ['IN_QUEUE', 'REFUNDED', 'COMPLETED'],
};

function invalidTransition(detail: string): AppError {
  return new AppError(409, 'INVALID_TRANSITION', 'Invalid Order State Transition', detail);
}

export function assertValidTransition(from: OrderStatus, to: OrderStatus): void {
  if (!ALLOWED_TRANSITIONS[from]?.includes(to)) {
    throw invalidTransition(`Cannot transition order from ${from} to ${to}`);
  }
}

export interface RecordedOrderEvent {
  id: number;
  order_id: string;
  from_status: string | null;
  to_status: string;
  actor: string;
  reason: string;
  created_at: string;
}

export async function transitionOrder(
  client: PoolClient,
  orderId: string,
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
  actor: string,
  reason: string
): Promise<RecordedOrderEvent> {
  assertValidTransition(fromStatus, toStatus);

  // AND status = $3: ถ้ามีคนเปลี่ยนสถานะไปก่อน ต้องไม่เขียนทับและไม่บันทึก event ผิด
  const updated = await client.query(
    `UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 AND status = $3`,
    [toStatus, orderId, fromStatus]
  );
  if (updated.rowCount !== 1) {
    throw invalidTransition(`Order is no longer in status ${fromStatus}`);
  }

  const evRes = await client.query<RecordedOrderEvent>(
    `INSERT INTO order_events (order_id, from_status, to_status, actor, reason)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, order_id, from_status, to_status, actor, reason, created_at`,
    [orderId, fromStatus, toStatus, actor, reason]
  );

  // BIGSERIAL ถูกส่งกลับจาก pg เป็น string
  const event = evRes.rows[0];
  return { ...event, id: Number(event.id) };
}