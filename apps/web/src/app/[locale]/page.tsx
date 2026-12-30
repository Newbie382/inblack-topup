import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fetchServerProducts } from '@/lib/api';
import { DICTIONARY, isValidLocale, type Locale } from '@/lib/i18n';
import { formatSatangToBaht } from '@/lib/money';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';

export const revalidate = 15;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const validLocale: Locale = isValidLocale(locale) ? locale : 'th';
  const t = DICTIONARY[validLocale];

  return {
    title: t.siteName,
    description: t.tagline,
    alternates: {
      canonical: `/${validLocale}`,
      languages: {
        th: '/th',
        en: '/en',
        'x-default': '/th',
      },
    },
  };
}

export default async function CatalogPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  const t = DICTIONARY[locale];
  const st = STOREFRONT_TEXT[locale];
  const products = await fetchServerProducts(15);
  const flashProduct = products.find((p) => p.sku === 'FLASH-SKIN-01');

  return (
    <div className="stack-md">
      <section className="hero" aria-labelledby="hero-heading">
        {flashProduct && (
          <span className="hero-eyebrow tabular">
            {st.flashBadge} · {flashProduct.stock !== null && flashProduct.stock > 0
              ? t.flashStockLeft(flashProduct.stock)
              : t.outOfStock}
          </span>
        )}
        <h1 id="hero-heading" className="hero-title">
          {st.heroTitle}
        </h1>
        <p className="hero-subtitle">{st.heroSubtitle}</p>
        <div className="hero-actions">
          <Link href={`/${locale}/checkout`} className="btn btn-primary">
            {t.buyNow}
          </Link>
          <Link href={`/${locale}/tracking`} className="btn btn-secondary">
            {st.heroSecondaryCta}
          </Link>
        </div>
      </section>

      <section aria-labelledby="catalog-heading">
        <div className="section-header">
          <h2 id="catalog-heading" className="section-title">
            {st.catalogHeading}
          </h2>
          <span className="muted">{st.priceInclVat}</span>
        </div>

        {products.length === 0 ? (
          <div className="card stack-sm">
            <h3 className="product-name">{st.catalogEmptyTitle}</h3>
            <p className="muted">{st.catalogEmptyDesc}</p>
          </div>
        ) : (
          <div className="grid-cards">
            {products.map((product) => {
              const outOfStock = product.stock !== null && product.stock <= 0;
              return (
                <article key={product.sku} className="card product-card">
                  <div className="product-card-top">
                    <div className="meta-row">
                      <span className="mono muted">{product.sku}</span>
                      {product.stock === null ? (
                        <span className="badge badge-success">{t.unlimitedStock}</span>
                      ) : outOfStock ? (
                        <span className="badge badge-error">{t.outOfStock}</span>
                      ) : (
                        <span className="badge badge-pending tabular">
                          {t.flashStockLeft(product.stock)}
                        </span>
                      )}
                    </div>

                    <h3 className="product-name">{product.name}</h3>
                    <p className="product-price tabular">
                      {formatSatangToBaht(product.price_satang)}
                    </p>

                    <div className="meta-row">
                      {product.max_per_order !== null && (
                        <span className="badge badge-neutral">
                          {t.limitPerOrder(product.max_per_order)}
                        </span>
                      )}
                      {product.max_per_email !== null && (
                        <span className="badge badge-neutral">
                          {t.limitPerEmail(product.max_per_email)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="meta-row">
                    <Link
                      href={`/${locale}/products/${encodeURIComponent(product.slug)}`}
                      className="btn btn-secondary"
                      style={{ flex: '1 1 auto' }}
                    >
                      {t.viewDetail}
                    </Link>
                    {!outOfStock ? (
                      <Link
                        href={`/${locale}/checkout?sku=${encodeURIComponent(product.sku)}`}
                        className="btn btn-primary"
                        style={{ flex: '1 1 auto' }}
                      >
                        {t.buyNow}
                      </Link>
                    ) : (
                      <button type="button" className="btn btn-secondary" disabled style={{ flex: '1 1 auto' }}>
                        {t.outOfStock}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}