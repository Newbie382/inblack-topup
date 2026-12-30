'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import {
  formatAdminDateTime,
  formatSatangInputString,
  hasMinRole,
  parseBahtStringToSatang,
  saveAdminProfile,
  type AdminProfile,
} from '@/lib/adminSession';
import { formatSatangToBaht } from '@/lib/money';
import { AdminShell } from '@/components/AdminShell';
import { StatusBadge } from '@/components/StatusBadge';

interface OrderEventRow {
  id: number;
  from_status?: string | null;
  to_status: string;
  actor?: string | null;
  reason?: string | null;
  created_at?: string;
}

interface WebhookRow {
  event_id: string;
  event_type?: string;
  type?: string;
  amount_satang?: number;
  received_at?: string;
}

interface FulfillmentRow {
  id?: number | string;
  reference: string;
  sku?: string;
  status: string;
  attempts: number;
  last_error?: string | null;
  last_attempt_at?: string | null;
}

interface OrderDetailModel {
  id: string;
  email: string;
  game_uid: string;
  status: string;
  payment_method: string;
  voucher_code?: string | null;
  subtotal_satang: number;
  discount_satang: number;
  net_satang: number;
  fee_satang: number;
  total_satang: number;
  vat_satang: number;
  refunded_satang: number;
  created_at?: string;
  items?: Array<{ sku: string; product_name?: string; unit_price_satang: number; qty: number }>;
  events: OrderEventRow[];
  webhooks: WebhookRow[];
  fulfillments: FulfillmentRow[];
}

type RawOrderDetail = Partial<OrderDetailModel> & {
  order?: Partial<OrderDetailModel>;
  processed_webhooks?: WebhookRow[];
};

const REFUNDABLE_STATUSES = new Set(['PAID', 'IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW']);

function normalizeOrderDetail(raw: RawOrderDetail, fallbackId: string): OrderDetailModel {
  const o = raw.order ?? raw;
  return {
    id: o.id ?? fallbackId,
    email: o.email ?? '-',
    game_uid: o.game_uid ?? '-',
    status: o.status ?? 'PENDING_PAYMENT',
    payment_method: o.payment_method ?? '-',
    voucher_code: o.voucher_code ?? null,
    subtotal_satang: Number(o.subtotal_satang ?? 0),
    discount_satang: Number(o.discount_satang ?? 0),
    net_satang: Number(o.net_satang ?? 0),
    fee_satang: Number(o.fee_satang ?? 0),
    total_satang: Number(o.total_satang ?? 0),
    vat_satang: Number(o.vat_satang ?? 0),
    refunded_satang: Number(o.refunded_satang ?? 0),
    created_at: o.created_at,
    items: o.items ?? raw.items ?? [],
    events: raw.events ?? o.events ?? [],
    webhooks: raw.webhooks ?? raw.processed_webhooks ?? o.webhooks ?? [],
    fulfillments: raw.fulfillments ?? o.fulfillments ?? [],
  };
}

function OrderDetailInner({ orderId, admin }: { orderId: string; admin: AdminProfile }) {
  const router = useRouter();
  const [detail, setDetail] = useState<OrderDetailModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [activeTab, setActiveTab] = useState<'events' | 'webhooks' | 'fulfillments'>('events');
  const [retrying, setRetrying] = useState(false);

  // Two-step Refund Dialog state
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundStep, setRefundStep] = useState<1 | 2>(1);
  const [refundMode, setRefundMode] = useState<'full' | 'partial'>('full');
  const [partialBaht, setPartialBaht] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundError, setRefundError] = useState('');
  const [refunding, setRefunding] = useState(false);
  const refundIdemKeyRef = useRef('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const raw = await apiFetch<RawOrderDetail>(`/api/v1/admin/orders/${encodeURIComponent(orderId)}`);
      setDetail(normalizeOrderDetail(raw, orderId));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        saveAdminProfile(null);
        saveCsrfToken(undefined);
        router.replace('/admin/login');
        return;
      }
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถโหลดรายละเอียดออเดอร์ได้');
    } finally {
      setLoading(false);
    }
  }, [orderId, router]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (!refundOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !refunding) {
        setRefundOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [refundOpen, refunding]);

  const handleRetryFulfillment = async () => {
    setRetrying(true);
    setActionMessage('');
    setError('');
    try {
      await apiFetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/retry-fulfillment`, {
        method: 'POST',
        csrf: true,
      });
      setActionMessage('ส่งคำสั่ง Retry Fulfillment เข้าคิวเรียบร้อยแล้ว');
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถสั่ง Retry Fulfillment ได้');
    } finally {
      setRetrying(false);
    }
  };

  if (loading) {
    return (
      <div className="stack-md" role="status" aria-busy="true">
        <div className="skeleton" style={{ height: 48, width: '60%' }} />
        <div className="skeleton" style={{ height: 220 }} />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="card stack-md">
        <div className="alert alert-error" role="alert">
          {error || 'ไม่พบออเดอร์นี้'}
        </div>
        <div>
          <Link href="/admin/orders" className="btn btn-secondary">
            ← กลับไปหน้ารายการออเดอร์
          </Link>
        </div>
      </div>
    );
  }

  const remainingRefundableSatang = Math.max(0, detail.total_satang - detail.refunded_satang);
  const canRetry = hasMinRole(admin.role, 'support') && (detail.status === 'FAILED' || detail.status === 'NEEDS_REVIEW');
  const canRefund =
    hasMinRole(admin.role, 'finance') &&
    REFUNDABLE_STATUSES.has(detail.status) &&
    remainingRefundableSatang > 0;

  const openRefundModal = () => {
    setRefundMode('full');
    setPartialBaht(formatSatangInputString(remainingRefundableSatang));
    setRefundReason('');
    setRefundError('');
    setRefundStep(1);
    refundIdemKeyRef.current = '';
    setRefundOpen(true);
  };

  const resolvedRefundSatang =
    refundMode === 'full' ? remainingRefundableSatang : parseBahtStringToSatang(partialBaht);

  const proceedToConfirmStep = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setRefundError('');
    if (resolvedRefundSatang === null || resolvedRefundSatang <= 0) {
      setRefundError('กรุณากรอกจำนวนเงินคืนเป็นตัวเลขทศนิยมไม่เกิน 2 ตำแหน่งและมากกว่า ฿0.00');
      return;
    }
    if (resolvedRefundSatang > remainingRefundableSatang) {
      setRefundError(
        `จำนวนเงินคืนต้องไม่เกินยอดคงเหลือที่คืนได้ (${formatSatangToBaht(remainingRefundableSatang)})`
      );
      return;
    }
    if (refundReason.trim().length < 3) {
      setRefundError('กรุณาระบุเหตุผลการคืนเงินอย่างน้อย 3 ตัวอักษร');
      return;
    }
    setRefundStep(2);
  };

  const submitRefund = async () => {
    if (resolvedRefundSatang === null || resolvedRefundSatang <= 0) return;
    setRefunding(true);
    setRefundError('');
    if (!refundIdemKeyRef.current) {
      refundIdemKeyRef.current = crypto.randomUUID();
    }
    try {
      await apiFetch(`/api/v1/admin/orders/${encodeURIComponent(detail.id)}/refund`, {
        method: 'POST',
        csrf: true,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': refundIdemKeyRef.current,
        },
        body: JSON.stringify({
          amount_satang: resolvedRefundSatang,
          reason: refundReason.trim(),
        }),
      });
      setRefundOpen(false);
      setActionMessage(`คืนเงินจำนวน ${formatSatangToBaht(resolvedRefundSatang)} เรียบร้อยแล้ว`);
      await loadDetail();
    } catch (err) {
      setRefundError(err instanceof ApiError ? err.detail : 'ไม่สามารถทำรายการคืนเงินได้');
    } finally {
      setRefunding(false);
    }
  };

  return (
    <div className="stack-md">
      <div className="order-card-head">
        <Link href="/admin/orders" className="btn btn-ghost">
          ← กลับไปหน้ารายการออเดอร์
        </Link>
        <div className="meta-row">
          {canRetry && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={retrying}
              onClick={() => void handleRetryFulfillment()}
            >
              {retrying ? 'กำลังส่งเข้าคิว...' : 'Retry Fulfillment'}
            </button>
          )}
          {canRefund && (
            <button type="button" className="btn btn-danger" onClick={openRefundModal}>
              คืนเงิน (Refund)
            </button>
          )}
        </div>
      </div>

      {actionMessage && (
        <div className="alert alert-success" role="status">
          {actionMessage}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <section className="card grid-2">
        <div className="stack-sm">
          <div className="meta-row">
            <StatusBadge status={detail.status} locale="th" />
            <span className="muted tabular">{formatAdminDateTime(detail.created_at)}</span>
          </div>
          <h1 className="section-title mono wrap-anywhere">{detail.id}</h1>
          <div className="muted wrap-anywhere">อีเมล: {detail.email}</div>
          <div className="muted mono">Game UID: {detail.game_uid}</div>
          <div className="muted">
            ช่องทางชำระ: <strong className="mono">{detail.payment_method}</strong>
            {detail.voucher_code ? ` · โค้ดส่วนลด: ${detail.voucher_code}` : ''}
          </div>
        </div>

        <aside className="surface stack-sm">
          <h2 className="section-title" style={{ fontSize: '1rem' }}>
            สรุปการเงิน (หน่วยสตางค์)
          </h2>
          <ul className="summary-list">
            <li className="summary-row">
              <span>ยอดสินค้า (Subtotal)</span>
              <span className="tabular">{formatSatangToBaht(detail.subtotal_satang)}</span>
            </li>
            <li className="summary-row">
              <span>ส่วนลด (Discount)</span>
              <span className="tabular">-{formatSatangToBaht(detail.discount_satang)}</span>
            </li>
            <li className="summary-row">
              <span>ยอดสุทธิ (Net)</span>
              <span className="tabular">{formatSatangToBaht(detail.net_satang)}</span>
            </li>
            <li className="summary-row">
              <span>ค่าธรรมเนียม (Fee)</span>
              <span className="tabular">{formatSatangToBaht(detail.fee_satang)}</span>
            </li>
            <li className="summary-row summary-total">
              <span>ยอดรวม (Total)</span>
              <span className="tabular">{formatSatangToBaht(detail.total_satang)}</span>
            </li>
            <li className="summary-row muted">
              <span>VAT 7% (รวมในยอด)</span>
              <span className="tabular">{formatSatangToBaht(detail.vat_satang)}</span>
            </li>
            <li className="summary-row" style={{ color: 'var(--status-error-fg)', fontWeight: 600 }}>
              <span>คืนเงินไปแล้ว</span>
              <span className="tabular">{formatSatangToBaht(detail.refunded_satang)}</span>
            </li>
            <li className="summary-row">
              <span>ยอดคงเหลือที่คืนได้</span>
              <span className="tabular">{formatSatangToBaht(remainingRefundableSatang)}</span>
            </li>
          </ul>
        </aside>
      </section>

      <section className="card stack-md">
        <div role="tablist" aria-label="Order history tabs" className="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'events'}
            className="btn tab-btn"
            onClick={() => setActiveTab('events')}
          >
            Timeline ({detail.events.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'webhooks'}
            className="btn tab-btn"
            onClick={() => setActiveTab('webhooks')}
          >
            Webhooks ({detail.webhooks.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'fulfillments'}
            className="btn tab-btn"
            onClick={() => setActiveTab('fulfillments')}
          >
            Fulfillments ({detail.fulfillments.length})
          </button>
        </div>

        {activeTab === 'events' && (
          detail.events.length === 0 ? (
            <p className="muted">ยังไม่มีประวัติ Event</p>
          ) : (
            <ol className="timeline">
              {detail.events.map((ev) => (
                <li key={ev.id} className="timeline-item">
                  <span className="timeline-dot" aria-hidden="true" />
                  <div className="meta-row">
                    <StatusBadge status={ev.to_status} locale="th" />
                    <span className="timeline-time">{formatAdminDateTime(ev.created_at)}</span>
                    {ev.actor && <span className="badge badge-neutral mono">{ev.actor}</span>}
                  </div>
                  {ev.reason && <p className="timeline-reason">{ev.reason}</p>}
                </li>
              ))}
            </ol>
          )
        )}

        {activeTab === 'webhooks' && (
          detail.webhooks.length === 0 ? (
            <p className="muted">ยังไม่มีประวัติ Webhook สำหรับออเดอร์นี้</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Event ID</th>
                    <th>ประเภท</th>
                    <th>จำนวนเงิน</th>
                    <th>เวลารับ</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.webhooks.map((wh) => (
                    <tr key={wh.event_id}>
                      <td className="mono">{wh.event_id}</td>
                      <td className="mono">{wh.event_type ?? wh.type ?? '-'}</td>
                      <td className="tabular">
                        {typeof wh.amount_satang === 'number' ? formatSatangToBaht(wh.amount_satang) : '-'}
                      </td>
                      <td className="tabular">{formatAdminDateTime(wh.received_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {activeTab === 'fulfillments' && (
          detail.fulfillments.length === 0 ? (
            <p className="muted">ยังไม่มีประวัติการเติมเกม</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>สถานะ</th>
                    <th>จำนวนครั้งที่ลอง</th>
                    <th>ลองล่าสุด</th>
                    <th>Error ล่าสุด</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.fulfillments.map((f, idx) => (
                    <tr key={`${f.reference}-${idx}`}>
                      <td className="mono">{f.reference}</td>
                      <td>
                        <StatusBadge status={f.status} locale="th" />
                      </td>
                      <td className="tabular">{f.attempts}</td>
                      <td className="tabular">{formatAdminDateTime(f.last_attempt_at)}</td>
                      <td className="wrap-anywhere">{f.last_error || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </section>

      {refundOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="refund-dialog-title"
        >
          <div className="modal-panel stack-md">
            <h2 id="refund-dialog-title" className="section-title">
              {refundStep === 1 ? 'ขั้นที่ 1/2: ระบุรายละเอียดการคืนเงิน' : 'ขั้นที่ 2/2: ยืนยันการคืนเงินถาวร'}
            </h2>

            {refundStep === 1 ? (
              <form onSubmit={proceedToConfirmStep} className="form-stack">
                <div className="muted">
                  ออเดอร์ <strong className="mono">{detail.id}</strong> · คืนได้สูงสุด{' '}
                  <strong className="tabular">{formatSatangToBaht(remainingRefundableSatang)}</strong>
                </div>

                <fieldset className="radio-stack">
                  <legend className="field-label" style={{ marginBottom: 'var(--space-1)' }}>
                    รูปแบบการคืนเงิน
                  </legend>
                  <label className="radio-card" data-selected={refundMode === 'full' ? 'true' : 'false'}>
                    <span className="radio-card-left">
                      <input
                        type="radio"
                        name="refund_mode"
                        checked={refundMode === 'full'}
                        onChange={() => {
                          refundIdemKeyRef.current = '';
                          setRefundMode('full');
                        }}
                      />
                      <span>คืนเงินเต็มจำนวนคงเหลือ ({formatSatangToBaht(remainingRefundableSatang)})</span>
                    </span>
                  </label>
                  <label className="radio-card" data-selected={refundMode === 'partial' ? 'true' : 'false'}>
                    <span className="radio-card-left">
                      <input
                        type="radio"
                        name="refund_mode"
                        checked={refundMode === 'partial'}
                        onChange={() => {
                          refundIdemKeyRef.current = '';
                          setRefundMode('partial');
                        }}
                      />
                      <span>คืนเงินบางส่วน (Partial Refund)</span>
                    </span>
                  </label>
                </fieldset>

                {refundMode === 'partial' && (
                  <div className="field">
                    <label htmlFor="refund-amount-baht" className="field-label">
                      จำนวนเงินคืน (บาท, สูงสุด 2 ตำแหน่ง)
                    </label>
                    <input
                      id="refund-amount-baht"
                      type="text"
                      inputMode="decimal"
                      className="input mono"
                      value={partialBaht}
                      onChange={(e) => {
                        refundIdemKeyRef.current = '';
                        setPartialBaht(e.target.value);
                      }}
                      placeholder="100.00"
                    />
                    <span className="field-hint tabular">
                      คิดเป็นหน่วยสตางค์:{' '}
                      {resolvedRefundSatang !== null ? `${resolvedRefundSatang.toLocaleString('th-TH')} สตางค์` : '-'}
                    </span>
                  </div>
                )}

                <div className="field">
                  <label htmlFor="refund-reason" className="field-label">
                    เหตุผลการคืนเงิน (บันทึกใน Audit Log)
                  </label>
                  <input
                    id="refund-reason"
                    type="text"
                    className="input"
                    required
                    value={refundReason}
                    onChange={(e) => {
                      refundIdemKeyRef.current = '';
                      setRefundReason(e.target.value);
                    }}
                    placeholder="เช่น เติมเกมไม่สำเร็จถาวร / ลูกค้าขอคืนเงิน"
                  />
                </div>

                {refundError && (
                  <div className="alert alert-error" role="alert">
                    {refundError}
                  </div>
                )}

                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setRefundOpen(false)}
                  >
                    ยกเลิก
                  </button>
                  <button type="submit" className="btn btn-primary">
                    ถัดไป: ตรวจสอบก่อนยืนยัน
                  </button>
                </div>
              </form>
            ) : (
              <div className="stack-md">
                <div className="modal-danger-box">
                  <strong>คำเตือน: การคืนเงินไม่สามารถย้อนกลับได้</strong>
                  <span>
                    เลขออเดอร์: <strong className="mono">{detail.id}</strong>
                  </span>
                  <span className="tabular">
                    ยอดคืนเงินรอบนี้:{' '}
                    <strong>{formatSatangToBaht(resolvedRefundSatang ?? 0)}</strong> (
                    {(resolvedRefundSatang ?? 0).toLocaleString('th-TH')} สตางค์)
                  </span>
                  <span className="tabular">
                    ยอดคืนเงินสะสมหลังทำรายการ:{' '}
                    <strong>
                      {formatSatangToBaht(detail.refunded_satang + (resolvedRefundSatang ?? 0))}
                    </strong>
                  </span>
                  <span className="wrap-anywhere">เหตุผล: {refundReason}</span>
                </div>

                {refundError && (
                  <div className="alert alert-error" role="alert">
                    {refundError}
                  </div>
                )}

                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={refunding}
                    onClick={() => setRefundStep(1)}
                  >
                    ย้อนกลับไปแก้ไข
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={refunding}
                    onClick={() => void submitRefund()}
                  >
                    {refunding ? 'กำลังดำเนินการคืนเงิน...' : 'ยืนยันการคืนเงินถาวร'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminOrderDetailClient({ orderId }: { orderId: string }) {
  return (
    <AdminShell requiredRole="viewer">
      {(admin) => <OrderDetailInner orderId={orderId} admin={admin} />}
    </AdminShell>
  );
}