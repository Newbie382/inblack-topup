'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch, ApiError, saveCsrfToken } from '@/lib/api';
import type { Locale } from '@/lib/i18n';
import { formatSatangToBaht } from '@/lib/money';
import { getLocalizedError, STOREFRONT_TEXT } from '@/lib/storefrontText';
import { StatusBadge } from '@/components/StatusBadge';

interface CustomerOrder {
  id: string;
  status: string;
  total_satang: number;
  created_at?: string;
  items?: Array<{ sku: string; product_name?: string; qty: number }>;
}

type OrdersListResponse = CustomerOrder[] | { orders?: CustomerOrder[]; items?: CustomerOrder[] };

interface OtpVerifyResponse {
  csrf_token?: string;
  csrfToken?: string;
  email?: string;
}

const CUSTOMER_SESSION_KEY = 'inblack_customer_session';

const ACTIVE_STATUSES = new Set([
  'PENDING_PAYMENT',
  'PAID',
  'IN_QUEUE',
  'IN_PROGRESS',
  'NEEDS_REVIEW',
]);

function hasCustomerSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  return window.sessionStorage.getItem(CUSTOMER_SESSION_KEY) === '1';
}

function setCustomerSessionHint(active: boolean): void {
  if (typeof window === 'undefined') return;
  if (active) {
    window.sessionStorage.setItem(CUSTOMER_SESSION_KEY, '1');
  } else {
    window.sessionStorage.removeItem(CUSTOMER_SESSION_KEY);
  }
}

function normalizeOrders(data: OrdersListResponse): CustomerOrder[] {
  if (Array.isArray(data)) return data;
  return data.orders ?? data.items ?? [];
}

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export function MyOrdersClient({ locale }: { locale: Locale }) {
  const st = STOREFRONT_TEXT[locale];

  const [checkingSession, setCheckingSession] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [activeTab, setActiveTab] = useState<'active' | 'past'>('active');

  // OTP Login state
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpExpiresSec, setOtpExpiresSec] = useState(0);
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadOrders = async (): Promise<boolean> => {
    try {
      const res = await apiFetch<OrdersListResponse>('/api/v1/orders');
      setOrders(normalizeOrders(res));
      setAuthenticated(true);
      setCustomerSessionHint(true);
      return true;
    } catch {
      setCustomerSessionHint(false);
      saveCsrfToken(undefined);
      setAuthenticated(false);
      setOrders([]);
      return false;
    }
  };

  useEffect(() => {
    if (!hasCustomerSessionHint()) {
      setAuthenticated(false);
      setCheckingSession(false);
      return;
    }

    let mounted = true;
    const init = async () => {
      try {
        const res = await apiFetch<OrdersListResponse>('/api/v1/orders');
        if (!mounted) return;
        setOrders(normalizeOrders(res));
        setAuthenticated(true);
      } catch {
        if (!mounted) return;
        setCustomerSessionHint(false);
        saveCsrfToken(undefined);
        setAuthenticated(false);
      } finally {
        if (mounted) setCheckingSession(false);
      }
    };
    void init();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (otpExpiresSec <= 0) return;
    const timer = window.setInterval(() => {
      setOtpExpiresSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpExpiresSec]);

  const handleRequestOtp = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      setStep('code');
      setOtpCode('');
      setOtpExpiresSec(300); // 5 นาทีตามข้อ 8.4
    } catch (err) {
      if (err instanceof ApiError) {
        setAuthError(getLocalizedError(locale, err.code, err.detail));
      } else {
        setAuthError(st.genericError);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setAuthError(st.otpInvalidCode);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<OtpVerifyResponse>('/api/v1/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), code: otpCode.trim() }),
      });
      saveCsrfToken(res.csrf_token ?? res.csrfToken);
      setCustomerSessionHint(true);
      await loadOrders();
    } catch (err) {
      if (err instanceof ApiError) {
        setAuthError(getLocalizedError(locale, err.code, err.detail));
      } else {
        setAuthError(st.genericError);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', csrf: true });
    } catch {
      // Clear local UI state even if session already expired
    }
    setCustomerSessionHint(false);
    saveCsrfToken(undefined);
    setAuthenticated(false);
    setOrders([]);
    setStep('email');
    setOtpCode('');
  };

  if (checkingSession) {
    return (
      <div className="stack-md" role="status" aria-busy="true">
        <div className="skeleton" style={{ height: 48, width: '50%' }} />
        <div className="skeleton" style={{ height: 180 }} />
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="stack-md" style={{ maxWidth: 480 }}>
        <div>
          <h1 className="hero-title">{st.myOrdersTitle}</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {st.myOrdersSubtitle}
          </p>
        </div>

        <section className="card form-stack">
          <h2 className="section-title">{st.otpRequestTitle}</h2>

          {step === 'email' ? (
            <form onSubmit={handleRequestOtp} className="form-stack">
              <div className="field">
                <label htmlFor="otp-email" className="field-label">
                  {st.emailLabel}
                </label>
                <input
                  id="otp-email"
                  type="email"
                  className="input"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="player@example.com"
                />
              </div>

              {authError && (
                <div className="alert alert-error" role="alert">
                  {authError}
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? st.sendingOtpBtn : st.sendOtpBtn}
              </button>
            </form>
          ) : (
            <form onSubmit={handleVerifyOtp} className="form-stack">
              <div className="alert alert-info">
                <span className="wrap-anywhere">{email}</span>
                <br />
                {otpExpiresSec > 0 ? st.otpExpiresIn(formatCountdown(otpExpiresSec)) : st.otpExpiredMsg}
              </div>

              <div className="field">
                <label htmlFor="otp-code" className="field-label">
                  {st.otpCodeLabel}
                </label>
                <input
                  id="otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="input mono"
                  required
                  value={otpCode}
                  aria-describedby="otp-hint"
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                />
                <span id="otp-hint" className="field-hint">
                  {st.otpCodeHint}
                </span>
              </div>

              {authError && (
                <div className="alert alert-error" role="alert">
                  {authError}
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? st.verifyingOtpBtn : st.verifyOtpBtn}
              </button>

              <div className="meta-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setStep('email')}
                >
                  {st.changeEmailBtn}
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    );
  }

  const activeOrders = orders.filter((o) => ACTIVE_STATUSES.has(o.status));
  const pastOrders = orders.filter((o) => !ACTIVE_STATUSES.has(o.status));
  const visibleOrders = activeTab === 'active' ? activeOrders : pastOrders;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab((prev) => (prev === 'active' ? 'past' : 'active'));
    }
  };

  return (
    <div className="stack-md">
      <div className="order-card-head">
        <h1 className="hero-title">{st.myOrdersTitle}</h1>
        <button type="button" className="btn btn-secondary" onClick={handleLogout}>
          {st.logoutBtn}
        </button>
      </div>

      <div role="tablist" aria-label={st.myOrdersTitle} className="tablist">
        <button
          type="button"
          role="tab"
          id="tab-active"
          aria-selected={activeTab === 'active'}
          aria-controls="panel-orders"
          className="btn tab-btn"
          onClick={() => setActiveTab('active')}
          onKeyDown={handleTabKeyDown}
        >
          {st.tabActive} ({activeOrders.length})
        </button>
        <button
          type="button"
          role="tab"
          id="tab-past"
          aria-selected={activeTab === 'past'}
          aria-controls="panel-orders"
          className="btn tab-btn"
          onClick={() => setActiveTab('past')}
          onKeyDown={handleTabKeyDown}
        >
          {st.tabPast} ({pastOrders.length})
        </button>
      </div>

      <section
        id="panel-orders"
        role="tabpanel"
        aria-labelledby={activeTab === 'active' ? 'tab-active' : 'tab-past'}
      >
        {visibleOrders.length === 0 ? (
          <div className="card">
            <p className="muted" style={{ margin: 0 }}>
              {activeTab === 'active' ? st.emptyActiveOrders : st.emptyPastOrders}
            </p>
          </div>
        ) : (
          <div className="stack-sm">
            {visibleOrders.map((order) => (
              <article key={order.id} className="card stack-sm">
                <div className="order-card-head">
                  <span className="mono wrap-anywhere" style={{ fontWeight: 700 }}>
                    {order.id}
                  </span>
                  <StatusBadge status={order.status} locale={locale} />
                </div>
                {order.items && order.items.length > 0 && (
                  <p className="muted" style={{ margin: 0 }}>
                    {order.items.map((it) => `${it.product_name || it.sku} × ${it.qty}`).join(', ')}
                  </p>
                )}
                <div className="order-card-head">
                  <span className="product-price tabular" style={{ fontSize: '1.125rem' }}>
                    {formatSatangToBaht(order.total_satang)}
                  </span>
                  <Link
                    href={`/${locale}/tracking?order_id=${encodeURIComponent(order.id)}`}
                    className="btn btn-secondary"
                  >
                    {st.viewTrackingBtn}
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}