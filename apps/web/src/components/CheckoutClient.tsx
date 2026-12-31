'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { apiFetch, ApiError, getCsrfToken, saveCsrfToken, type Product } from '@/lib/api';
import { DICTIONARY, type Locale } from '@/lib/i18n';
import {
  calculateOrderPrice,
  formatSatangToBaht,
  KNOWN_VOUCHERS,
  type PaymentMethod,
} from '@/lib/money';
import { getLocalizedError, STOREFRONT_TEXT } from '@/lib/storefrontText';

interface CartLine {
  sku: string;
  qty: number;
}

interface CreateOrderResponse {
  id: string;
  total_satang: number;
  payment_url?: string;
}

const GAME_UID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PAYMENT_METHODS: PaymentMethod[] = ['PROMPTPAY', 'TRUEMONEY', 'CARD'];

function isSafeRedirectUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getMaxQtyForProduct(product: Product): number {
  const limits: number[] = [99];
  if (product.max_per_order !== null) limits.push(product.max_per_order);
  if (product.stock !== null) limits.push(Math.max(product.stock, 0));
  return Math.min(...limits);
}

export function CheckoutClient({
  locale,
  products,
  initialSku,
}: {
  locale: Locale;
  products: Product[];
  initialSku?: string;
}) {
  const t = DICTIONARY[locale];
  const st = STOREFRONT_TEXT[locale];

  const productMap = useMemo(
    () => new Map(products.map((p) => [p.sku, p])),
    [products]
  );

  const defaultSku =
    (initialSku && productMap.has(initialSku) && initialSku) ||
    products.find((p) => p.stock === null || p.stock > 0)?.sku ||
    '';

  const [cart, setCart] = useState<CartLine[]>(() =>
    defaultSku ? [{ sku: defaultSku, qty: 1 }] : []
  );
  const [addSku, setAddSku] = useState<string>(defaultSku);
  const [gameUid, setGameUid] = useState('');
  const [email, setEmail] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('PROMPTPAY');
  const [voucherInput, setVoucherInput] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    cart?: string;
    gameUid?: string;
    email?: string;
  }>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // เก็บ Idempotency-Key เดิมไว้สำหรับการกดซ้ำด้วยข้อมูลเดิม และสร้างใหม่เมื่อผู้ใช้เปลี่ยนข้อมูล
  const idempotencyKeyRef = useRef<string>('');
  const resetIdempotencyKey = () => {
    idempotencyKeyRef.current = '';
  };

  const normalizedVoucher = voucherInput.trim().toUpperCase();
  const knownVoucher = normalizedVoucher ? KNOWN_VOUCHERS[normalizedVoucher] ?? null : null;

  const pricedItems = useMemo(() => {
    return cart
      .map((line) => {
        const prod = productMap.get(line.sku);
        return prod ? { priceSatang: prod.price_satang, qty: line.qty } : null;
      })
      .filter((x): x is { priceSatang: number; qty: number } => x !== null);
  }, [cart, productMap]);

  const breakdown = useMemo(
    () => calculateOrderPrice(pricedItems, knownVoucher, paymentMethod),
    [pricedItems, knownVoucher, paymentMethod]
  );

  const feePreviews = useMemo(() => {
    return {
      PROMPTPAY: calculateOrderPrice(pricedItems, knownVoucher, 'PROMPTPAY').fee,
      TRUEMONEY: calculateOrderPrice(pricedItems, knownVoucher, 'TRUEMONEY').fee,
      CARD: calculateOrderPrice(pricedItems, knownVoucher, 'CARD').fee,
    };
  }, [pricedItems, knownVoucher]);

  const updateLineQty = (sku: string, nextQty: number) => {
    const prod = productMap.get(sku);
    if (!prod) return;
    const maxQty = getMaxQtyForProduct(prod);
    const clamped = Math.max(1, Math.min(maxQty, nextQty));
    resetIdempotencyKey();
    setCart((prev) => prev.map((item) => (item.sku === sku ? { ...item, qty: clamped } : item)));
  };

  const removeLine = (sku: string) => {
    resetIdempotencyKey();
    setCart((prev) => prev.filter((item) => item.sku !== sku));
  };

  const addLine = () => {
    if (!addSku) return;
    const prod = productMap.get(addSku);
    if (!prod || (prod.stock !== null && prod.stock <= 0)) return;
    resetIdempotencyKey();
    setFieldErrors((prev) => ({ ...prev, cart: undefined }));
    setCart((prev) => {
      const existing = prev.find((item) => item.sku === addSku);
      const maxQty = getMaxQtyForProduct(prod);
      if (!existing) return [...prev, { sku: addSku, qty: 1 }];
      return prev.map((item) =>
        item.sku === addSku ? { ...item, qty: Math.min(maxQty, item.qty + 1) } : item
      );
    });
  };

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitError('');

    const nextErrors: { cart?: string; gameUid?: string; email?: string } = {};
    if (cart.length === 0) nextErrors.cart = st.emptyCartError;
    if (!GAME_UID_RE.test(gameUid.trim())) nextErrors.gameUid = st.gameUidInvalid;
    if (!EMAIL_RE.test(email.trim())) nextErrors.email = st.emailInvalid;

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }

    setSubmitting(true);
    const payload = JSON.stringify({
      email: email.trim(),
      game_uid: gameUid.trim(),
      payment_method: paymentMethod,
      ...(normalizedVoucher ? { voucher_code: normalizedVoucher } : {}),
      items: cart.map((c) => ({ sku: c.sku, qty: c.qty })),
    });

    const submitOrder = (asGuest: boolean) =>
      apiFetch<CreateOrderResponse>('/api/v1/orders', {
        method: 'POST',
        csrf: !asGuest,
        credentials: asGuest ? 'omit' : 'include',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: payload,
      });

    try {
      const hasCsrf = Boolean(getCsrfToken());
      let res: CreateOrderResponse;
      try {
        // หากไม่มี CSRF token (Guest หรือเปิดแท็บใหม่ที่มี session cookie ค้าง) ให้ยิงแบบไม่แนบ cookie
        res = await submitOrder(!hasCsrf);
      } catch (firstErr) {
        // หาก CSRF token ที่เก็บไว้หมดอายุ/ไม่ตรงกับ session ปัจจุบัน ให้ล้างแล้วลองใหม่แบบ Guest ด้วย Idempotency-Key เดิม
        if (firstErr instanceof ApiError && firstErr.status === 403 && hasCsrf) {
          saveCsrfToken(undefined);
          res = await submitOrder(true);
        } else {
          throw firstErr;
        }
      }

      if (res.payment_url && isSafeRedirectUrl(res.payment_url)) {
        window.location.assign(res.payment_url);
      } else {
        window.location.assign(`/${locale}/tracking?order_id=${encodeURIComponent(res.id)}`);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'IDEMPOTENCY_KEY_REUSED') resetIdempotencyKey();
        setSubmitError(getLocalizedError(locale, err.code, err.detail));
      } else {
        setSubmitError(st.genericError);
      }
      setSubmitting(false);
    }
  };

  const voucherMessage = useMemo(() => {
    if (!normalizedVoucher) return null;
    if (!knownVoucher) return { kind: 'info' as const, text: st.voucherUnknownHint };
    if (breakdown.subtotal >= knownVoucher.minSubtotalSatang) {
      return { kind: 'success' as const, text: st.voucherApplied(knownVoucher.code) };
    }
    return {
      kind: 'error' as const,
      text: st.voucherMinNotMet(knownVoucher.code, formatSatangToBaht(knownVoucher.minSubtotalSatang)),
    };
  }, [normalizedVoucher, knownVoucher, breakdown.subtotal, st]);

  return (
    <div className="stack-md">
      <div>
        <Link href={`/${locale}`} className="btn btn-ghost">
          ← {st.backToCatalog}
        </Link>
        <h1 className="hero-title" style={{ marginTop: 'var(--space-2)' }}>
          {st.checkoutTitle}
        </h1>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          {st.checkoutSubtitle}
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="grid-2">
        <div className="card form-stack">
          <section className="stack-sm" aria-labelledby="items-heading">
            <h2 id="items-heading" className="section-title">
              {st.itemsHeading}
            </h2>

            {cart.length === 0 ? (
              <div className="alert alert-error" role="alert">
                {fieldErrors.cart || st.emptyCartError}
              </div>
            ) : (
              <div className="stack-sm">
                {cart.map((line) => {
                  const prod = productMap.get(line.sku);
                  if (!prod) return null;
                  const maxQty = getMaxQtyForProduct(prod);
                  return (
                    <div key={line.sku} className="cart-item-row">
                      <div style={{ minWidth: 0, flex: '1 1 160px' }}>
                        <div className="product-name" style={{ fontSize: '1rem' }}>
                          {prod.name}
                        </div>
                        <div className="muted tabular">
                          <span className="mono">{prod.sku}</span> · {formatSatangToBaht(prod.price_satang)}
                          {prod.max_per_order !== null ? ` · ${t.limitPerOrder(prod.max_per_order)}` : ''}
                        </div>
                      </div>
                      <div className="qty-controls">
                        <button
                          type="button"
                          className="btn btn-secondary qty-btn"
                          aria-label={`${st.qtyLabel} - ${prod.name}`}
                          onClick={() => updateLineQty(line.sku, line.qty - 1)}
                          disabled={line.qty <= 1}
                        >
                          −
                        </button>
                        <span className="tabular" style={{ minWidth: 24, textAlign: 'center', fontWeight: 700 }}>
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary qty-btn"
                          aria-label={`${st.qtyLabel} + ${prod.name}`}
                          onClick={() => updateLineQty(line.sku, line.qty + 1)}
                          disabled={line.qty >= maxQty}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => removeLine(line.sku)}
                        >
                          {st.removeBtn}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="inline-row">
              <div className="field">
                <label htmlFor="add-package" className="field-label">
                  {st.addPackageLabel}
                </label>
                <select
                  id="add-package"
                  className="select"
                  value={addSku}
                  onChange={(e) => setAddSku(e.target.value)}
                >
                  {products.map((prod) => (
                    <option
                      key={prod.sku}
                      value={prod.sku}
                      disabled={prod.stock !== null && prod.stock <= 0}
                    >
                      {prod.name} ({formatSatangToBaht(prod.price_satang)})
                      {prod.stock !== null && prod.stock <= 0 ? ` — ${t.outOfStock}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" className="btn btn-secondary" onClick={addLine}>
                + {st.addPackageBtn}
              </button>
            </div>
          </section>

          <div className="field">
            <label htmlFor="game-uid" className="field-label">
              {st.gameUidLabel}
            </label>
            <input
              id="game-uid"
              type="text"
              className="input mono"
              autoComplete="off"
              required
              value={gameUid}
              aria-invalid={Boolean(fieldErrors.gameUid)}
              aria-describedby={fieldErrors.gameUid ? 'game-uid-error' : 'game-uid-hint'}
              onChange={(e) => {
                resetIdempotencyKey();
                setGameUid(e.target.value);
                if (fieldErrors.gameUid) setFieldErrors((p) => ({ ...p, gameUid: undefined }));
              }}
              placeholder="UID-100001"
            />
            <span id="game-uid-hint" className="field-hint">
              {st.gameUidHint}
            </span>
            {fieldErrors.gameUid && (
              <span id="game-uid-error" className="field-error" role="alert">
                {fieldErrors.gameUid}
              </span>
            )}
          </div>

          <div className="field">
            <label htmlFor="checkout-email" className="field-label">
              {st.emailLabel}
            </label>
            <input
              id="checkout-email"
              type="email"
              className="input"
              autoComplete="email"
              required
              value={email}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'checkout-email-error' : undefined}
              onChange={(e) => {
                resetIdempotencyKey();
                setEmail(e.target.value);
                if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
              }}
              placeholder="player@example.com"
            />
            {fieldErrors.email && (
              <span id="checkout-email-error" className="field-error" role="alert">
                {fieldErrors.email}
              </span>
            )}
          </div>

          <fieldset className="radio-stack">
            <legend className="field-label" style={{ marginBottom: 'var(--space-2)' }}>
              {st.paymentHeading}
            </legend>
            {PAYMENT_METHODS.map((method) => {
              const info = st.paymentLabels[method];
              const selected = paymentMethod === method;
              return (
                <label
                  key={method}
                  className="radio-card"
                  data-selected={selected ? 'true' : 'false'}
                >
                  <span className="radio-card-left">
                    <input
                      type="radio"
                      name="payment_method"
                      value={method}
                      checked={selected}
                      onChange={() => {
                        resetIdempotencyKey();
                        setPaymentMethod(method);
                      }}
                    />
                    <span className="stack-sm" style={{ gap: 2 }}>
                      <strong>{info.title}</strong>
                      <span className="muted">{info.desc}</span>
                    </span>
                  </span>
                  <span className="tabular" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                    {formatSatangToBaht(feePreviews[method])}
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="field">
            <label htmlFor="voucher-code" className="field-label">
              {st.voucherLabel}
            </label>
            <input
              id="voucher-code"
              type="text"
              className="input mono"
              autoComplete="off"
              value={voucherInput}
              aria-describedby={voucherMessage ? 'voucher-feedback' : 'voucher-hint'}
              onChange={(e) => {
                resetIdempotencyKey();
                setVoucherInput(e.target.value);
              }}
              placeholder="SAVE10"
            />
            <span id="voucher-hint" className="field-hint">
              {st.voucherHint}
            </span>
            {voucherMessage && (
              <span
                id="voucher-feedback"
                className={
                  voucherMessage.kind === 'error'
                    ? 'field-error'
                    : voucherMessage.kind === 'success'
                      ? 'field-hint'
                      : 'field-hint'
                }
                style={
                  voucherMessage.kind === 'success'
                    ? { color: 'var(--status-success-fg)', fontWeight: 600 }
                    : undefined
                }
                role="status"
                aria-live="polite"
              >
                {voucherMessage.text}
              </span>
            )}
          </div>
        </div>

        <aside className="card stack-md" aria-labelledby="summary-heading">
          <h2 id="summary-heading" className="section-title">
            {st.summaryHeading}
          </h2>

          <ul className="summary-list">
            <li className="summary-row">
              <span>{st.subtotal}</span>
              <span className="tabular">{formatSatangToBaht(breakdown.subtotal)}</span>
            </li>
            <li className="summary-row">
              <span>{st.discount}</span>
              <span className="tabular">
                {breakdown.discount > 0 ? `-${formatSatangToBaht(breakdown.discount)}` : formatSatangToBaht(0)}
              </span>
            </li>
            <li className="summary-row">
              <span>{st.net}</span>
              <span className="tabular">{formatSatangToBaht(breakdown.net)}</span>
            </li>
            <li className="summary-row">
              <span>{st.fee}</span>
              <span className="tabular">{formatSatangToBaht(breakdown.fee)}</span>
            </li>
          </ul>

          <hr className="summary-divider" />

          <div className="summary-row summary-total">
            <span>{st.total}</span>
            <span className="tabular">{formatSatangToBaht(breakdown.total)}</span>
          </div>
          <div className="summary-row muted">
            <span>{st.vatIncluded}</span>
            <span className="tabular">{formatSatangToBaht(breakdown.vat)}</span>
          </div>

          {submitError && (
            <div className="alert alert-error" role="alert">
              {submitError}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || cart.length === 0}
            style={{ width: '100%' }}
          >
            {submitting ? st.submittingOrder : st.submitOrder}
          </button>
        </aside>
      </form>
    </div>
  );
}