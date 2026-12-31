'use client';

import { useEffect, useState } from 'react';
import { apiFetch, ApiError, PUBLIC_API_BASE } from '@/lib/api';
import type { Locale } from '@/lib/i18n';
import { formatSatangToBaht } from '@/lib/money';
import { isValidOrderId } from '@/lib/orderId';
import { getLocalizedError, STOREFRONT_TEXT } from '@/lib/storefrontText';
import {
  getCustomerStepIndex,
  getStatusLabel,
  StatusBadge,
} from '@/components/StatusBadge';

interface OrderEventItem {
  id: number;
  from_status?: string | null;
  to_status: string;
  actor?: string | null;
  reason?: string | null;
  created_at?: string;
}

interface OrderItemSummary {
  sku: string;
  product_name?: string;
  unit_price_satang: number;
  qty: number;
}

interface TrackedOrder {
  id: string;
  status: string;
  game_uid?: string;
  payment_method?: string;
  subtotal_satang?: number;
  discount_satang?: number;
  net_satang?: number;
  fee_satang?: number;
  total_satang?: number;
  vat_satang?: number;
  refunded_satang?: number;
  created_at?: string;
  expires_at?: string;
  items?: OrderItemSummary[];
}

type TrackApiResponse = {
  order?: TrackedOrder;
  stream_token: string;
  events: OrderEventItem[];
} & Partial<TrackedOrder>;

function extractOrder(res: TrackApiResponse, fallbackId: string): TrackedOrder {
  if (res.order) return res.order;
  return {
    id: res.id || fallbackId,
    status: res.status || res.events[res.events.length - 1]?.to_status || 'PENDING_PAYMENT',
    game_uid: res.game_uid,
    payment_method: res.payment_method,
    subtotal_satang: res.subtotal_satang,
    discount_satang: res.discount_satang,
    net_satang: res.net_satang,
    fee_satang: res.fee_satang,
    total_satang: res.total_satang,
    vat_satang: res.vat_satang,
    refunded_satang: res.refunded_satang,
    created_at: res.created_at,
    expires_at: res.expires_at,
    items: res.items,
  };
}

function mergeEvents(existing: OrderEventItem[], incoming: OrderEventItem): OrderEventItem[] {
  const byId = new Map<number, OrderEventItem>();
  for (const ev of existing) byId.set(ev.id, ev);
  byId.set(incoming.id, incoming);
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

function formatDateTime(iso: string | undefined, locale: Locale): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'th' ? 'th-TH' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(d);
}

export function OrderTrackingClient({
  locale,
  initialOrderId = '',
}: {
  locale: Locale;
  initialOrderId?: string;
}) {
  const st = STOREFRONT_TEXT[locale];

  const [orderIdInput, setOrderIdInput] = useState(initialOrderId);
  const [emailInput, setEmailInput] = useState('');
  const [orderIdError, setOrderIdError] = useState(() =>
    initialOrderId && !isValidOrderId(initialOrderId) ? st.orderIdChecksumError : ''
  );
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retryAfterSec, setRetryAfterSec] = useState(0);

  const [trackedOrder, setTrackedOrder] = useState<TrackedOrder | null>(null);
  const [events, setEvents] = useState<OrderEventItem[]>([]);
  const [streamToken, setStreamToken] = useState('');
  const [streamState, setStreamState] = useState<'idle' | 'connected' | 'reconnecting'>('idle');
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  // นับถอยหลังเมื่อติด Rate Limit 429 (Retry-After)
  useEffect(() => {
    if (retryAfterSec <= 0) return;
    const timer = window.setInterval(() => {
      setRetryAfterSec((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAfterSec]);

  const trackedOrderId = trackedOrder?.id ?? '';

  // เชื่อมต่อ SSE Real-time ข้าม api-1 / api-2 (เบราว์เซอร์ส่ง Last-Event-ID ให้อัตโนมัติเมื่อต่อใหม่)
 useEffect(() => {
  if (!trackedOrderId || !streamToken) return;

  const url = `${PUBLIC_API_BASE}/api/v1/orders/${encodeURIComponent(trackedOrderId)}/events?token=${encodeURIComponent(streamToken)}`;
    const es = new EventSource(url, { withCredentials: true });

    const handleEventPayload = (evt: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(evt.data) as Partial<OrderEventItem>;
        const parsedId =
          typeof parsed.id === 'number'
            ? parsed.id
            : Number.parseInt(evt.lastEventId, 10);
        if (!Number.isFinite(parsedId) || !parsed.to_status) return;

        const incoming: OrderEventItem = {
          id: parsedId,
          from_status: parsed.from_status ?? null,
          to_status: parsed.to_status,
          actor: parsed.actor ?? null,
          reason: parsed.reason ?? null,
          created_at: parsed.created_at,
        };

        setEvents((prev) => mergeEvents(prev, incoming));
        setTrackedOrder((prev) =>
          prev ? { ...prev, status: incoming.to_status } : prev
        );
        setLiveAnnouncement(
          `${incoming.to_status}: ${getStatusLabel(incoming.to_status, locale)}`
        );
      } catch {
        // Ignore heartbeat or malformed non-JSON frame
      }
    };

    es.onopen = () => setStreamState('connected');
    es.onerror = () => setStreamState('reconnecting');
    es.onmessage = handleEventPayload;
    es.addEventListener('status', handleEventPayload as EventListener);
    es.addEventListener('order_event', handleEventPayload as EventListener);

    return () => {
      es.close();
      setStreamState('idle');
    };
  }, [trackedOrderId, streamToken, locale]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');

    const cleanedId = orderIdInput.trim();
    if (!isValidOrderId(cleanedId)) {
      setOrderIdError(st.orderIdChecksumError);
      return;
    }
    setOrderIdError('');

    setLoading(true);
    try {
      const res = await apiFetch<TrackApiResponse>('/api/v1/orders/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: cleanedId, email: emailInput.trim() }),
      });

      const ord = extractOrder(res, cleanedId);
      const sortedEvents = [...res.events].sort((a, b) => a.id - b.id);
      setTrackedOrder(ord);
      setEvents(sortedEvents);
      setStreamToken(res.stream_token);
      setLiveAnnouncement(getStatusLabel(ord.status, locale));
    } catch (err) {
      setTrackedOrder(null);
      setEvents([]);
      setStreamToken('');
      if (err instanceof ApiError) {
        if (err.status === 429 && err.retryAfter && err.retryAfter > 0) {
          setRetryAfterSec(err.retryAfter);
        }
        setFormError(getLocalizedError(locale, err.code, err.detail));
      } else {
        setFormError(st.genericError);
      }
    } finally {
      setLoading(false);
    }
  };

  const activeStep = trackedOrder ? getCustomerStepIndex(trackedOrder.status) : -1;

  return (
    <div className="stack-md">
      <div>
        <h1 className="hero-title">{st.trackingTitle}</h1>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          {st.trackingSubtitle}
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="card form-stack">
        <div className="inline-row inline-row-top">
          <div className="field">
            <label htmlFor="track-order-id" className="field-label">
              {st.orderIdLabel}
            </label>
            <input
              id="track-order-id"
              type="text"
              className="input mono"
              required
              value={orderIdInput}
              aria-invalid={Boolean(orderIdError)}
              aria-describedby={orderIdError ? 'track-order-id-error' : 'track-order-id-hint'}
              onChange={(e) => {
                const v = e.target.value;
                setOrderIdInput(v);
                if (orderIdError && isValidOrderId(v)) setOrderIdError('');
              }}
              placeholder="ORD-2587965432159-229"
            />
            <span id="track-order-id-hint" className="field-hint">
              {st.orderIdHint}
            </span>
            {orderIdError && (
              <span id="track-order-id-error" className="field-error" role="alert">
                {orderIdError}
              </span>
            )}
          </div>

          <div className="field">
            <label htmlFor="track-email" className="field-label">
              {st.emailLabel}
            </label>
            <input
              id="track-email"
              type="email"
              className="input"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="player@example.com"
            />
          </div>
        </div>

        {formError && (
          <div className="alert alert-error" role="alert">
            {formError}
            {retryAfterSec > 0 ? ` — ${st.retryCountdown(retryAfterSec)}` : ''}
          </div>
        )}

        <div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || retryAfterSec > 0}
          >
            {retryAfterSec > 0
              ? st.retryCountdown(retryAfterSec)
              : loading
                ? st.searchingBtn
                : st.searchOrderBtn}
          </button>
        </div>
      </form>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {trackedOrder && (
        <section className="stack-md" aria-label={trackedOrder.id}>
          <div className="card stack-md">
            <div className="order-card-head">
              <div>
                <div className="muted">{st.orderIdLabel}</div>
                <div className="mono wrap-anywhere" style={{ fontSize: '1.125rem', fontWeight: 700 }}>
                  {trackedOrder.id}
                </div>
              </div>
              <div className="meta-row">
                <StatusBadge status={trackedOrder.status} locale={locale} />
                <span className="live-indicator">
                  <span
                    className="live-dot"
                    aria-hidden="true"
                    style={{
                      color:
                        streamState === 'connected'
                          ? 'var(--status-success-fg)'
                          : 'var(--status-pending-fg)',
                    }}
                  />
                  {streamState === 'connected'
                    ? st.liveConnected
                    : streamState === 'reconnecting'
                      ? st.liveReconnecting
                      : st.liveIdle}
                </span>
              </div>
            </div>

            <ol className="stepper" aria-label="Order progress">
              {st.steps.map((label, idx) => {
                const state =
                  activeStep < 0
                    ? 'idle'
                    : idx < activeStep
                      ? 'done'
                      : idx === activeStep
                        ? 'active'
                        : 'idle';
                return (
                  <li
                    key={label}
                    className="step-item"
                    data-state={state}
                    aria-current={state === 'active' ? 'step' : undefined}
                  >
                    <span className="tabular muted">0{idx + 1}</span>
                    <span>{label}</span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="grid-2">
            <div className="card stack-sm">
              <h2 className="section-title">{st.timelineHeading}</h2>
              {events.length === 0 ? (
                <p className="muted">-</p>
              ) : (
                <ol className="timeline">
                  {events.map((ev) => (
                    <li key={ev.id} className="timeline-item">
                      <span className="timeline-dot" aria-hidden="true" />
                      <div className="meta-row">
                        <StatusBadge status={ev.to_status} locale={locale} />
                        <span className="timeline-time">
                          {formatDateTime(ev.created_at, locale)}
                        </span>
                      </div>
                      {ev.reason && <p className="timeline-reason">{ev.reason}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <aside className="card stack-sm">
              <h2 className="section-title">{st.receiptHeading}</h2>
              {trackedOrder.items && trackedOrder.items.length > 0 && (
                <ul className="summary-list">
                  {trackedOrder.items.map((item, idx) => (
                    <li key={`${item.sku}-${idx}`} className="summary-row">
                      <span className="wrap-anywhere">
                        {item.product_name || item.sku} × {item.qty}
                      </span>
                      <span className="tabular">
                        {formatSatangToBaht(BigInt(item.unit_price_satang) * BigInt(item.qty))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <hr className="summary-divider" />
              <ul className="summary-list">
                {typeof trackedOrder.subtotal_satang === 'number' && (
                  <li className="summary-row">
                    <span>{st.subtotal}</span>
                    <span className="tabular">{formatSatangToBaht(trackedOrder.subtotal_satang)}</span>
                  </li>
                )}
                {typeof trackedOrder.discount_satang === 'number' && (
                  <li className="summary-row">
                    <span>{st.discount}</span>
                    <span className="tabular">-{formatSatangToBaht(trackedOrder.discount_satang)}</span>
                  </li>
                )}
                {typeof trackedOrder.fee_satang === 'number' && (
                  <li className="summary-row">
                    <span>{st.fee}</span>
                    <span className="tabular">{formatSatangToBaht(trackedOrder.fee_satang)}</span>
                  </li>
                )}
                {typeof trackedOrder.total_satang === 'number' && (
                  <li className="summary-row summary-total">
                    <span>{st.total}</span>
                    <span className="tabular">{formatSatangToBaht(trackedOrder.total_satang)}</span>
                  </li>
                )}
                {typeof trackedOrder.vat_satang === 'number' && (
                  <li className="summary-row muted">
                    <span>{st.vatIncluded}</span>
                    <span className="tabular">{formatSatangToBaht(trackedOrder.vat_satang)}</span>
                  </li>
                )}
                {typeof trackedOrder.refunded_satang === 'number' && trackedOrder.refunded_satang > 0 && (
                  <li className="summary-row" style={{ color: 'var(--status-error-fg)', fontWeight: 600 }}>
                    <span>{st.refundedAmount}</span>
                    <span className="tabular">{formatSatangToBaht(trackedOrder.refunded_satang)}</span>
                  </li>
                )}
              </ul>
            </aside>
          </div>
        </section>
      )}
    </div>
  );
}