'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import { formatAdminDateTime, saveAdminProfile, type AdminProfile } from '@/lib/adminSession';
import { formatSatangToBaht } from '@/lib/money';
import { AdminShell } from '@/components/AdminShell';
import { StatusBadge, type OrderStatus } from '@/components/StatusBadge';

interface AdminOrderRow {
  id: string;
  email: string;
  game_uid: string;
  status: string;
  total_satang: number;
  refunded_satang?: number;
  created_at: string;
}

interface OrdersPageResponse {
  items?: AdminOrderRow[];
  orders?: AdminOrderRow[];
  data?: AdminOrderRow[];
  next_cursor?: string | null;
  nextCursor?: string | null;
}

const ALL_STATUSES: OrderStatus[] = [
  'PENDING_PAYMENT',
  'PAID',
  'IN_QUEUE',
  'IN_PROGRESS',
  'COMPLETED',
  'EXPIRED',
  'PAYMENT_FAILED',
  'FAILED',
  'REFUNDED',
  'NEEDS_REVIEW',
];

function OrdersTableContent({ admin }: { admin: AdminProfile }) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [rows, setRows] = useState<AdminOrderRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const fetchOrders = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError('');

      const qs = new URLSearchParams();
      qs.set('limit', '25');
      if (cursor) qs.set('cursor', cursor);
      if (statusFilter) qs.set('status', statusFilter);
      if (fromDate) qs.set('from', `${fromDate}T00:00:00.000Z`);
      if (toDate) qs.set('to', `${toDate}T23:59:59.999Z`);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      try {
        const res = await apiFetch<OrdersPageResponse>(`/api/v1/admin/orders?${qs.toString()}`);
        const incoming = res.items ?? res.orders ?? res.data ?? [];
        const resolvedCursor = res.next_cursor ?? res.nextCursor ?? null;

        setRows((prev) => {
          if (!append) return incoming;
          // กันรายการซ้ำกรณีมีออเดอร์ใหม่แทรกระหว่างโหลดหน้าถัดไป
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...incoming.filter((r) => !seen.has(r.id))];
        });
        setNextCursor(resolvedCursor);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          saveAdminProfile(null);
          saveCsrfToken(undefined);
          router.replace('/admin/login');
          return;
        }
        setError(err instanceof ApiError ? err.detail : 'ไม่สามารถโหลดรายการออเดอร์ได้');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [statusFilter, fromDate, toDate, searchQuery, router]
  );

  useEffect(() => {
    void fetchOrders(null, false);
  }, [fetchOrders]);

  const handleFilterSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void fetchOrders(null, false);
  };

  return (
    <div className="stack-md">
      <div className="order-card-head">
        <div>
          <h1 className="hero-title">จัดการออเดอร์ (Cursor Pagination)</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            รองรับข้อมูล 100,000+ รายการโดยไม่ซ้ำหรือข้ามแถวเมื่อมีออเดอร์ใหม่เข้า
          </p>
        </div>
        {admin.role === 'viewer' && (
          <span className="badge badge-pending">โหมด Viewer: ซ่อนข้อมูลส่วนบุคคล (PII Masked)</span>
        )}
      </div>

      <form onSubmit={handleFilterSubmit} className="card form-stack">
        <div className="filter-grid">
          <div className="field">
            <label htmlFor="filter-q" className="field-label">
              ค้นหา (Order ID / Email / UID)
            </label>
            <input
              id="filter-q"
              type="text"
              className="input mono"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ORD-... หรือ email"
            />
          </div>

          <div className="field">
            <label htmlFor="filter-status" className="field-label">
              สถานะ
            </label>
            <select
              id="filter-status"
              className="select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">ทุกสถานะ</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="filter-from" className="field-label">
              ตั้งแต่วันที่
            </label>
            <input
              id="filter-from"
              type="date"
              className="input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="filter-to" className="field-label">
              ถึงวันที่
            </label>
            <input
              id="filter-to"
              type="date"
              className="input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        </div>

        <div className="meta-row">
          <button type="submit" className="btn btn-primary" disabled={loading}>
            ค้นหา / กรอง
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setStatusFilter('');
              setFromDate('');
              setToDate('');
              setSearchQuery('');
            }}
          >
            ล้างตัวกรอง
          </button>
        </div>
      </form>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="stack-sm" role="status" aria-busy="true">
          <div className="skeleton" style={{ height: 52 }} />
          <div className="skeleton" style={{ height: 52 }} />
          <div className="skeleton" style={{ height: 52 }} />
        </div>
      ) : rows.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            ไม่พบออเดอร์ตามเงื่อนไขที่ค้นหา
          </p>
        </div>
      ) : (
        <div className="stack-md">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>เลขออเดอร์</th>
                  <th>สถานะ</th>
                  <th>อีเมล</th>
                  <th>Game UID</th>
                  <th>ยอดรวม</th>
                  <th>เวลาสร้าง</th>
                  <th>จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="mono">{row.id}</td>
                    <td>
                      <StatusBadge status={row.status} locale="th" />
                    </td>
                    <td className="wrap-anywhere">{row.email}</td>
                    <td className="mono">{row.game_uid}</td>
                    <td className="tabular">{formatSatangToBaht(row.total_satang)}</td>
                    <td className="tabular">{formatAdminDateTime(row.created_at)}</td>
                    <td>
                      <Link href={`/admin/orders/${encodeURIComponent(row.id)}`} className="btn btn-secondary">
                        รายละเอียด
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="order-card-head">
            <span className="muted tabular">แสดงแล้ว {rows.length.toLocaleString('th-TH')} รายการ</span>
            {nextCursor ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={loadingMore}
                onClick={() => void fetchOrders(nextCursor, true)}
              >
                {loadingMore ? 'กำลังโหลดหน้าถัดไป...' : 'โหลดหน้าถัดไป (Next Cursor)'}
              </button>
            ) : (
              <span className="muted">แสดงครบทุกรายการแล้ว</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminOrdersPage() {
  return <AdminShell requiredRole="viewer">{(admin) => <OrdersTableContent admin={admin} />}</AdminShell>;
}