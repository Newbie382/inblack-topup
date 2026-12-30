'use client';

import { useState } from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import { formatSatangToBaht } from '@/lib/money';
import { AdminShell } from '@/components/AdminShell';

interface DiscrepancyItem {
  event_id?: string;
  order_id?: string;
  type?: string;
  provider_amount_satang?: number;
  system_amount_satang?: number;
  amount_satang?: number;
  provider_status?: string;
  system_status?: string;
  reason?: string;
}

interface RawReconcileResponse {
  summary?: {
    matched?: number;
    provider_only?: number;
    system_only?: number;
    amount_mismatch?: number;
    status_mismatch?: number;
  };
  discrepancies?: {
    providerOnly?: DiscrepancyItem[];
    provider_only?: DiscrepancyItem[];
    systemOnly?: DiscrepancyItem[];
    system_only?: DiscrepancyItem[];
    amountMismatch?: DiscrepancyItem[];
    amount_mismatch?: DiscrepancyItem[];
    statusMismatch?: DiscrepancyItem[];
    status_mismatch?: DiscrepancyItem[];
  };
}

interface NormalizedReconcile {
  matched: number;
  providerOnly: DiscrepancyItem[];
  systemOnly: DiscrepancyItem[];
  amountMismatch: DiscrepancyItem[];
  statusMismatch: DiscrepancyItem[];
}

function normalizeReconcile(raw: RawReconcileResponse): NormalizedReconcile {
  const d = raw.discrepancies ?? {};
  return {
    matched: Number(raw.summary?.matched ?? 0),
    providerOnly: d.providerOnly ?? d.provider_only ?? [],
    systemOnly: d.systemOnly ?? d.system_only ?? [],
    amountMismatch: d.amountMismatch ?? d.amount_mismatch ?? [],
    statusMismatch: d.statusMismatch ?? d.status_mismatch ?? [],
  };
}

function DiscrepancyTable({
  title,
  items,
}: {
  title: string;
  items: DiscrepancyItem[];
}) {
  if (items.length === 0) return null;
  return (
    <section className="card stack-sm">
      <h2 className="section-title">
        {title} ({items.length})
      </h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Event ID</th>
              <th>ยอด Provider</th>
              <th>ยอดระบบเรา</th>
              <th>รายละเอียด</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, idx) => (
              <tr key={`${item.order_id ?? ''}-${item.event_id ?? idx}`}>
                <td className="mono">{item.order_id || '-'}</td>
                <td className="mono">{item.event_id || '-'}</td>
                <td className="tabular">
                  {typeof (item.provider_amount_satang ?? item.amount_satang) === 'number'
                    ? formatSatangToBaht((item.provider_amount_satang ?? item.amount_satang) as number)
                    : '-'}
                </td>
                <td className="tabular">
                  {typeof item.system_amount_satang === 'number'
                    ? formatSatangToBaht(item.system_amount_satang)
                    : '-'}
                </td>
                <td className="wrap-anywhere">
                  {item.reason ||
                    (item.provider_status || item.system_status
                      ? `Provider: ${item.provider_status ?? '-'} / System: ${item.system_status ?? '-'}`
                      : item.type || '-')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ReconciliationContent() {
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<NormalizedReconcile | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setCsvText(await file.text());
    setError('');
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!csvText.trim()) {
      setError('กรุณาเลือกไฟล์ Settlement CSV หรือวางข้อมูล CSV ก่อนตรวจสอบ');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const raw = await apiFetch<RawReconcileResponse>('/api/v1/admin/reconciliation', {
        method: 'POST',
        csrf: true,
        headers: { 'Content-Type': 'text/csv' },
        body: csvText,
      });
      setResult(normalizeReconcile(raw));
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถตรวจสอบ Reconciliation ได้');
    } finally {
      setSubmitting(false);
    }
  };

  const totalDiscrepancies = result
    ? result.providerOnly.length +
      result.systemOnly.length +
      result.amountMismatch.length +
      result.statusMismatch.length
    : 0;

  return (
    <div className="stack-md">
      <div>
        <h1 className="hero-title">Reconciliation (กระทบยอด Payment)</h1>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          อัปโหลดไฟล์ Settlement CSV (คอลัมน์: <span className="mono">event_id,order_id,type,amount_satang,settled_at</span>)
        </p>
      </div>

      <form onSubmit={handleSubmit} className="card form-stack">
        <div className="dropzone">
          <label htmlFor="settlement-file" className="field-label">
            เลือกไฟล์ Settlement CSV จาก Payment Provider
          </label>
          <input
            id="settlement-file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void handleFileChange(e)}
          />
          {fileName && <span className="muted">ไฟล์ที่เลือก: {fileName}</span>}
        </div>

        <div className="field">
          <label htmlFor="settlement-raw" className="field-label">
            หรือวางข้อมูล CSV โดยตรง
          </label>
          <textarea
            id="settlement-raw"
            rows={5}
            className="input mono"
            style={{ minHeight: 120 }}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="event_id,order_id,type,amount_satang,settled_at"
          />
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'กำลังกระทบยอด...' : 'อัปโหลดและตรวจสอบยอด'}
          </button>
        </div>
      </form>

      {result && (
        <div className="stack-md">
          {totalDiscrepancies === 0 ? (
            <div className="alert alert-success" role="status">
              กระทบยอดตรงกัน 100% — ไม่พบรายการผิดปกติ (ตรงกัน {result.matched} รายการ)
            </div>
          ) : (
            <div className="alert alert-error" role="alert">
              พบรายการไม่ตรงกันทั้งหมด {totalDiscrepancies} รายการ กรุณาตรวจสอบตาม Runbook
            </div>
          )}

          <div className="kpi-grid">
            <div className={`kpi-card ${result.providerOnly.length > 0 ? 'kpi-card-danger' : ''}`}>
              <span className="kpi-label">มีที่ Provider เท่านั้น (providerOnly)</span>
              <span className="kpi-value tabular">{result.providerOnly.length}</span>
            </div>
            <div className={`kpi-card ${result.systemOnly.length > 0 ? 'kpi-card-danger' : ''}`}>
              <span className="kpi-label">มีในระบบเราเท่านั้น (systemOnly)</span>
              <span className="kpi-value tabular">{result.systemOnly.length}</span>
            </div>
            <div className={`kpi-card ${result.amountMismatch.length > 0 ? 'kpi-card-danger' : ''}`}>
              <span className="kpi-label">ยอดเงินไม่ตรง (amountMismatch)</span>
              <span className="kpi-value tabular">{result.amountMismatch.length}</span>
            </div>
            <div className={`kpi-card ${result.statusMismatch.length > 0 ? 'kpi-card-danger' : ''}`}>
              <span className="kpi-label">สถานะไม่ตรง (statusMismatch)</span>
              <span className="kpi-value tabular">{result.statusMismatch.length}</span>
            </div>
          </div>

          <DiscrepancyTable title="1. มีที่ Provider แต่ไม่มีในระบบ (providerOnly)" items={result.providerOnly} />
          <DiscrepancyTable title="2. มีในระบบแต่ไม่มีที่ Provider (systemOnly)" items={result.systemOnly} />
          <DiscrepancyTable title="3. ยอดเงินไม่ตรง (amountMismatch)" items={result.amountMismatch} />
          <DiscrepancyTable title="4. สถานะไม่ตรง (statusMismatch)" items={result.statusMismatch} />
        </div>
      )}
    </div>
  );
}

export default function AdminReconciliationPage() {
  return <AdminShell requiredRole="finance">{() => <ReconciliationContent />}</AdminShell>;
}