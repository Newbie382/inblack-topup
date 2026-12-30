'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import { formatAdminDateTime, saveAdminProfile } from '@/lib/adminSession';
import { AdminShell } from '@/components/AdminShell';

interface AuditLogEntry {
  id: number | string;
  actor_email: string;
  actor_role: string;
  action: string;
  target_id?: string | null;
  detail?: unknown;
  created_at: string;
}

type RawAuditResponse = AuditLogEntry[] | { items?: AuditLogEntry[]; logs?: AuditLogEntry[] };

function AuditLogsContent() {
  const router = useRouter();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const raw = await apiFetch<RawAuditResponse>('/api/v1/admin/audit-logs?limit=100');
      const list = Array.isArray(raw) ? raw : raw.items ?? raw.logs ?? [];
      setLogs(list);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        saveAdminProfile(null);
        saveCsrfToken(undefined);
        router.replace('/admin/login');
        return;
      }
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถโหลด Audit Logs ได้');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="stack-md">
      <div className="order-card-head">
        <div>
          <h1 className="hero-title">Audit Logs</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            บันทึกการกระทำของผู้ดูแลระบบทุกคำสั่ง (อ่านอย่างเดียว)
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => void loadLogs()}>
          รีเฟรช
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="stack-sm" role="status" aria-busy="true">
          <div className="skeleton" style={{ height: 48 }} />
          <div className="skeleton" style={{ height: 48 }} />
        </div>
      ) : logs.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            ยังไม่มีบันทึก Audit Log
          </p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>ผู้ดำเนินการ</th>
                <th>บทบาท</th>
                <th>Action</th>
                <th>Target ID</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((entry) => (
                <tr key={entry.id}>
                  <td className="tabular">{formatAdminDateTime(entry.created_at)}</td>
                  <td className="wrap-anywhere">{entry.actor_email}</td>
                  <td>
                    <span className="badge badge-neutral mono">{entry.actor_role}</span>
                  </td>
                  <td className="mono">{entry.action}</td>
                  <td className="mono">{entry.target_id || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function AdminAuditLogsPage() {
  return <AdminShell requiredRole="viewer">{() => <AuditLogsContent />}</AdminShell>;
}