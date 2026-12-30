import type { Locale } from '@/lib/i18n';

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

const STATUS_META: Record<
  OrderStatus,
  { th: string; en: string; className: string; stepIndex: number }
> = {
  PENDING_PAYMENT: { th: 'รอชำระเงิน', en: 'Pending Payment', className: 'badge-pending', stepIndex: 0 },
  PAID: { th: 'อยู่ในคิว', en: 'In Queue (Paid)', className: 'badge-queue', stepIndex: 1 },
  IN_QUEUE: { th: 'อยู่ในคิว', en: 'In Queue', className: 'badge-queue', stepIndex: 1 },
  IN_PROGRESS: { th: 'กำลังดำเนินการ', en: 'In Progress', className: 'badge-progress', stepIndex: 2 },
  COMPLETED: { th: 'เสร็จสิ้น', en: 'Completed', className: 'badge-success', stepIndex: 3 },
  EXPIRED: { th: 'หมดอายุ', en: 'Expired', className: 'badge-neutral', stepIndex: -1 },
  PAYMENT_FAILED: { th: 'ชำระเงินไม่สำเร็จ', en: 'Payment Failed', className: 'badge-error', stepIndex: -1 },
  FAILED: { th: 'เติมไม่สำเร็จ', en: 'Top-Up Failed', className: 'badge-error', stepIndex: -1 },
  REFUNDED: { th: 'คืนเงินแล้ว', en: 'Refunded', className: 'badge-neutral', stepIndex: -1 },
  NEEDS_REVIEW: { th: 'รอตรวจสอบ', en: 'Needs Review', className: 'badge-pending', stepIndex: -1 },
};

export function getStatusLabel(status: string, locale: Locale = 'th'): string {
  const meta = STATUS_META[status as OrderStatus];
  return meta ? meta[locale] : status;
}

export function getCustomerStepIndex(status: string): number {
  const meta = STATUS_META[status as OrderStatus];
  return meta ? meta.stepIndex : -1;
}

export function StatusBadge({ status, locale = 'th' }: { status: string; locale?: Locale }) {
  const meta = STATUS_META[status as OrderStatus] ?? {
    th: status,
    en: status,
    className: 'badge-neutral',
  };
  return <span className={`badge ${meta.className}`}>{meta[locale]}</span>;
}