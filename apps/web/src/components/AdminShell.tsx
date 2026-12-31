'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { apiFetch, saveCsrfToken } from '@/lib/api';
import {
  getAdminProfile,
  hasMinRole,
  saveAdminProfile,
  type AdminProfile,
  type AdminRole,
} from '@/lib/adminSession';

interface AdminNavItem {
  href: string;
  label: string;
  minRole: AdminRole;
  exact?: boolean;
}

const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  { href: '/admin', label: 'Dashboard สด', minRole: 'viewer', exact: true },
  { href: '/admin/orders', label: 'ออเดอร์ (100k+)', minRole: 'viewer' },
  { href: '/admin/reconciliation', label: 'Reconciliation', minRole: 'finance' },
  { href: '/admin/catalog', label: 'สินค้า & โค้ดส่วนลด', minRole: 'superadmin' },
  { href: '/admin/users', label: 'ผู้ใช้ Admin', minRole: 'superadmin' },
  { href: '/admin/audit-logs', label: 'Audit Logs', minRole: 'viewer' },
];

interface AdminShellProps {
  requiredRole?: AdminRole;
  children: (admin: AdminProfile) => React.ReactNode;
}

export function AdminShell({ requiredRole = 'viewer', children }: AdminShellProps) {
  const pathname = usePathname() || '/admin';
  const router = useRouter();
  const [admin, setAdmin] = useState<AdminProfile | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const cached = getAdminProfile();
    if (cached) {
      setAdmin(cached);
      setChecking(false);
      return;
    }

    setChecking(false);
    router.replace(`/admin/login?next=${encodeURIComponent(pathname)}`);
  }, [pathname, router]);

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', csrf: true });
    } catch {
      // Clear local state regardless of server expiry
    }
    saveAdminProfile(null);
    saveCsrfToken(undefined);
    router.replace('/admin/login');
  };

  if (checking) {
    return (
      <div className="stack-md" role="status" aria-busy="true">
        <div className="skeleton" style={{ height: 56 }} />
        <div className="skeleton" style={{ height: 220 }} />
      </div>
    );
  }

  if (!admin) {
    return null;
  }

  const allowed = hasMinRole(admin.role, requiredRole);

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar" aria-label="Admin navigation">
        <div className="stack-sm">
          <div className="meta-row">
            <span className="badge badge-error">Admin Portal</span>
            <span className="badge badge-neutral mono">{admin.role}</span>
          </div>
          <div className="muted wrap-anywhere">{admin.email}</div>
        </div>

        <nav>
          <ul className="admin-nav-list">
            {ADMIN_NAV_ITEMS.filter((item) => hasMinRole(admin.role, item.minRole)).map((item) => {
              const isActive = item.exact
                ? pathname === item.href
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="admin-nav-link"
                    aria-current={isActive ? 'page' : undefined}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <button type="button" className="btn btn-secondary" onClick={handleLogout}>
          ออกจากระบบ
        </button>
      </aside>

      <div className="admin-main">
        {allowed ? (
          children(admin)
        ) : (
          <section className="card stack-sm" role="alert">
            <h1 className="section-title">ไม่มีสิทธิ์เข้าถึงหน้านี้ (403 Forbidden)</h1>
            <p className="muted">
              บทบาทปัจจุบันของคุณคือ <strong className="mono">{admin.role}</strong> แต่หน้านี้ต้องใช้สิทธิ์ระดับ{' '}
              <strong className="mono">{requiredRole}</strong> ขึ้นไป
            </p>
            <div>
              <Link href="/admin" className="btn btn-primary">
                กลับไปหน้า Dashboard
              </Link>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}