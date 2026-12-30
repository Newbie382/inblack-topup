'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import { saveAdminProfile, type AdminProfile } from '@/lib/adminSession';
import { formatSatangToBaht } from '@/lib/money';
import { AdminShell } from '@/components/AdminShell';
import { StatusBadge } from '@/components/StatusBadge';

interface DashboardData {
  orders_per_minute: number;
  today_sales_satang: number;
  queue: {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
  };
  by_status: Record<string, number>;
}

interface RawQueueStats {
  waiting?: number;
  active?: number;
  delayed?: number;
  failed?: number;
  dlq?: number;
  dead_letter?: number;
}

interface RawDashboardResponse {
  orders_per_minute?: number;
  ordersPerMinute?: number;
  today_sales_satang?: number;
  todaySalesSatang?: number;
  queue?: RawQueueStats;
  queue_depth?: RawQueueStats;
  dlq_count?: number;
  by_status?: Record<string, number>;
  orders_by_status?: Record<string, number>;
}

function normalizeDashboard(raw: RawDashboardResponse): DashboardData {
  const q: RawQueueStats = raw.queue ?? raw.queue_depth ?? {};
  return {
    orders_per_minute: Number(raw.orders_per_minute ?? raw.ordersPerMinute ?? 0),
    today_sales_satang: Number(raw.today_sales_satang ?? raw.todaySalesSatang ?? 0),
    queue: {
      waiting: Number(q.waiting ?? 0),
      active: Number(q.active ?? 0),
      delayed: Number(q.delayed ?? 0),
      failed: Number(q.failed ?? q.dlq ?? q.dead_letter ?? raw.dlq_count ?? 0),
    },
    by_status: raw.by_status ?? raw.orders_by_status ?? {},
  };
}

function DashboardContent({ admin }: { admin: AdminProfile }) {
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');

  const loadDashboard = useCallback(async () => {
    try {
      const raw = await apiFetch<RawDashboardResponse>('/api/v1/admin/dashboard');
      setData(normalizeDashboard(raw));
      setError('');
      setLastUpdated(new Date().toLocaleTimeString('th-TH'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        saveAdminProfile(null);
        saveCsrfToken(undefined);
        router.replace('/admin/login');
        return;
      }
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถโหลดข้อมูล Dashboard ได้');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadDashboard();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadDashboard();
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadDashboard]);

  return (
    <div className="stack-md">
      <div className="order-card-head">
        <div>
          <h1 className="hero-title">Dashboard ปฏิบัติการสด</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            อัปเดตอัตโนมัติทุก 5 วินาที · สิทธิ์ <span className="mono">{admin.role}</span>
            {lastUpdated ? ` · ล่าสุด ${lastUpdated}` : ''}
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => void loadDashboard()}>
          รีเฟรชตอนนี้
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="kpi-grid" role="status" aria-busy="true">
          <div className="skeleton" style={{ height: 108 }} />
          <div className="skeleton" style={{ height: 108 }} />
          <div className="skeleton" style={{ height: 108 }} />
          <div className="skeleton" style={{ height: 108 }} />
        </div>
      ) : data ? (
        <>
          <section className="kpi-grid" aria-label="Live KPIs">
            <article className="kpi-card">
              <span className="kpi-label">ออเดอร์ต่อนาที</span>
              <span className="kpi-value tabular">{data.orders_per_minute}</span>
              <span className="muted">คำสั่งซื้อ / 1 นาทีล่าสุด</span>
            </article>

            <article className="kpi-card">
              <span className="kpi-label">ยอดขายวันนี้</span>
              <span className="kpi-value tabular" style={{ color: 'var(--brand-accent-text)' }}>
                {formatSatangToBaht(data.today_sales_satang)}
              </span>
              <span className="muted">คำนวณหน่วยสตางค์ (รวม VAT)</span>
            </article>

            <article className="kpi-card">
              <span className="kpi-label">คิวเติมเกม (Waiting / Active / Delayed)</span>
              <span className="kpi-value tabular">
                {data.queue.waiting} / {data.queue.active} / {data.queue.delayed}
              </span>
              <span className="muted">BullMQ Fulfillment Queue</span>
            </article>

            <article className={`kpi-card ${data.queue.failed > 0 ? 'kpi-card-danger' : ''}`}>
              <span className="kpi-label">Dead-Letter Queue (DLQ)</span>
              <span className="kpi-value tabular">{data.queue.failed}</span>
              <span className="muted" style={data.queue.failed > 0 ? { color: 'inherit' } : undefined}>
                {data.queue.failed > 0 ? 'ต้องตรวจสอบและสั่ง Retry / Refund' : 'ไม่มีงานค้างใน DLQ'}
              </span>
            </article>
          </section>

          {Object.keys(data.by_status).length > 0 && (
            <section className="card stack-sm" aria-labelledby="status-breakdown-heading">
              <div className="order-card-head">
                <h2 id="status-breakdown-heading" className="section-title">
                  จำนวนออเดอร์แยกตามสถานะ
                </h2>
                <Link href="/admin/orders" className="btn btn-secondary">
                  ดูตารางออเดอร์ทั้งหมด
                </Link>
              </div>
              <div className="kpi-grid">
                {Object.entries(data.by_status).map(([status, count]) => (
                  <div key={status} className="surface order-card-head">
                    <StatusBadge status={status} locale="th" />
                    <strong className="tabular" style={{ fontSize: '1.125rem' }}>
                      {Number(count).toLocaleString('th-TH')}
                    </strong>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}

export default function AdminDashboardPage() {
  return <AdminShell requiredRole="viewer">{(admin) => <DashboardContent admin={admin} />}</AdminShell>;
}