'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import { isAdminRole, saveAdminProfile } from '@/lib/adminSession';

interface AdminLoginResponse {
  email?: string;
  role?: string;
  csrf_token?: string;
  csrfToken?: string;
  admin?: { email?: string; role?: string };
}

function getSafeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/admin') || raw.startsWith('//')) return '/admin';
  return raw;
}

function AdminLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiFetch<AdminLoginResponse>('/api/v1/auth/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const resolvedEmail = res.admin?.email ?? res.email ?? email.trim();
      const resolvedRole = res.admin?.role ?? res.role;
      const csrf = res.csrf_token ?? res.csrfToken;

      saveCsrfToken(csrf);
      saveAdminProfile({
        email: resolvedEmail,
        role: isAdminRole(resolvedRole) ? resolvedRole : 'viewer',
      });

      router.replace(getSafeNextPath(searchParams.get('next')));
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.detail || 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
      } else {
        setError('ไม่สามารถเชื่อมต่อระบบเข้าสู่ระบบได้');
      }
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, marginInline: 'auto' }} className="stack-md">
      <div className="stack-sm">
        <span className="badge badge-neutral" style={{ alignSelf: 'flex-start' }}>
          Internal Portal · noindex
        </span>
        <h1 className="hero-title">เข้าสู่ระบบ Admin Portal</h1>
        <p className="muted" style={{ margin: 0 }}>
          บัญชีทดสอบ: viewer / support / finance / superadmin (@inblackm.local)
        </p>
      </div>

      <form onSubmit={handleSubmit} autoComplete="off" className="card form-stack">
        <div className="field">
          <label htmlFor="admin-email" className="field-label">
            อีเมลผู้ดูแลระบบ
          </label>
          <input
            id="admin-email"
            type="email"
            className="input"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="finance@inblackm.local"
          />
        </div>

        <div className="field">
          <label htmlFor="admin-password" className="field-label">
            รหัสผ่าน
          </label>
          <input
            id="admin-password"
            type="password"
            className="input"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
          />
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบ'}
        </button>
      </form>
    </div>
  );
}

export default function AdminLoginPage() {
  return (
    <Suspense fallback={<div className="skeleton" style={{ height: 260, maxWidth: 460, marginInline: 'auto' }} />}>
      <AdminLoginForm />
    </Suspense>
  );
}