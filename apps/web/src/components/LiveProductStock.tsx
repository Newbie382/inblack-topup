'use client';

import { useEffect, useRef, useState } from 'react';
import { PUBLIC_API_BASE, type Product } from '@/lib/api';
import { DICTIONARY, type Locale } from '@/lib/i18n';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';

interface LiveProductStockProps {
  slug: string;
  initialStock: number | null;
  locale: Locale;
}

export function LiveProductStock({ slug, initialStock, locale }: LiveProductStockProps) {
  const t = DICTIONARY[locale];
  const st = STOREFRONT_TEXT[locale];
  const [stock, setStock] = useState<number | null>(initialStock);
  const [announcement, setAnnouncement] = useState('');
  const prevStockRef = useRef<number | null>(initialStock);

  useEffect(() => {
    if (initialStock === null) return;
    let cancelled = false;

    const refreshStock = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const resp = await fetch(
          `${PUBLIC_API_BASE}/api/v1/products/${encodeURIComponent(slug)}`,
          { cache: 'no-store' }
        );
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as Product;
        if (cancelled) return;
        setStock(data.stock);
        if (data.stock !== null && data.stock !== prevStockRef.current) {
          prevStockRef.current = data.stock;
          setAnnouncement(st.liveStockChanged(data.stock));
        }
      } catch {
        // Keep last known stock on transient network error
      }
    };

    const timer = window.setInterval(() => {
      void refreshStock();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [slug, initialStock, st]);

  if (stock === null) {
    return <span className="badge badge-success">{t.unlimitedStock}</span>;
  }

  return (
    <div className="meta-row">
      {stock <= 0 ? (
        <span className="badge badge-error">{t.outOfStock}</span>
      ) : (
        <span className="badge badge-pending tabular">{t.flashStockLeft(stock)}</span>
      )}
      <span className="live-indicator">
        <span className="live-dot" aria-hidden="true" />
        {st.liveStockLabel}
      </span>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </div>
  );
}