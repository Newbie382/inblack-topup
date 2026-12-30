'use client';

import { useState } from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import type { AdminRole } from '@/lib/adminSession';
import { AdminShell } from '@/components/AdminShell';

function AdminUsersContent() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AdminRole>('support');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/admin/users', {
        method: 'POST',
        csrf: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password, role }),
      });
      setMessage(`สร้างผู้ใช้ Admin ${email.trim()} (บทบาท ${role}) เรียบร้อยแล้ว`);
      setEmail('');
      setPassword('');
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถสร้างผู้ใช้ Admin ได้');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="stack-md" style={{ maxWidth: 560 }}>
      <div>
        <h1 className="hero-title">จัดการผู้ใช้ Admin</h1>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          สิทธิ์ Superadmin เท่านั้น — สร้างบัญชีใหม่พร้อมกำหนดบทบาท RBAC
        </p>
      </div>

      <form onSubmit={handleSubmit} className="card form-stack">
        <div className="field">
          <label htmlFor="new-admin-email" className="field-label">
            อีเมล
          </label>
          <input
            id="new-admin-email"
            type="email"
            className="input"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ops@inblackm.local"
          />
        </div>

        <div className="field">
          <label htmlFor="new-admin-password" className="field-label">
            รหัสผ่าน (อย่างน้อย 8 ตัวอักษร)
          </label>
          <input
            id="new-admin-password"
            type="password"
            className="input"
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="new-admin-role" className="field-label">
            บทบาท (RBAC Role)
          </label>
          <select
            id="new-admin-role"
            className="select"
            value={role}
            onChange={(e) => setRole(e.target.value as AdminRole)}
          >
            <option value="viewer">viewer (ดูอย่างเดียว + Mask PII)</option>
            <option value="support">support (ดู PII + Retry Fulfillment)</option>
            <option value="finance">finance (Support + Refund + Reconciliation)</option>
            <option value="superadmin">superadmin (สิทธิ์ทั้งหมด)</option>
          </select>
        </div>

        {message && (
          <div className="alert alert-success" role="status">
            {message}
          </div>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'กำลังสร้างผู้ใช้...' : 'สร้างบัญชี Admin'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function AdminUsersPage() {
  return <AdminShell requiredRole="superadmin">{() => <AdminUsersContent />}</AdminShell>;
}