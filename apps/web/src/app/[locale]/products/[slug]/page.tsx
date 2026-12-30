import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fetchServerProductBySlug, fetchServerProducts } from '@/lib/api';
import { DICTIONARY, isValidLocale, type Locale } from '@/lib/i18n';
import { formatSatangToBaht } from '@/lib/money';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';
import { LiveProductStock } from '@/components/LiveProductStock';

export const revalidate = 10;
export const dynamicParams = true;

function satangToDecimalString(satang: number): string {
  const value = BigInt(satang);
  const baht = value / 100n;
  const fraction = (value % 100n).toString().padStart(2, '0');
  return `${baht.toString()}.${fraction}`;
}

function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

export async function generateStaticParams() {
  const products = await fetchServerProducts(60);
  const locales: Locale[] = ['th', 'en'];
  return locales.flatMap((locale) =>
    products.map((product) => ({ locale, slug: product.slug }))
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  const validLocale: Locale = isValidLocale(locale) ? locale : 'th';
  const product = await fetchServerProductBySlug(slug);
  if (!product) {
    return {
      title: STOREFRONT_TEXT[validLocale].productNotFoundTitle,
      robots: { index: false, follow: false },
    };
  }

  return {
    title: product.name,
    description: `${product.name} (${product.sku}) — ${formatSatangToBaht(product.price_satang)} (${STOREFRONT_TEXT[validLocale].priceInclVat})`,
    alternates: {
      canonical: `/${validLocale}/products/${product.slug}`,
      languages: {
        th: `/th/products/${product.slug}`,
        en: `/en/products/${product.slug}`,
        'x-default': `/th/products/${product.slug}`,
      },
    },
    openGraph: {
      title: product.name,
      description: `${formatSatangToBaht(product.price_satang)} · ${STOREFRONT_TEXT[validLocale].priceInclVat}`,
      type: 'website',
    },
  };
}

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  const product = await fetchServerProductBySlug(slug);
  if (!product) {
    notFound();
  }

  const t = DICTIONARY[locale];
  const st = STOREFRONT_TEXT[locale];
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost';
  const outOfStock = product.stock !== null && product.stock <= 0;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    sku: product.sku,
    description: `${product.name} — InBlackM Top-Up`,
    image: [`${siteUrl}/${locale}/products/${product.slug}/opengraph-image`],
    brand: {
      '@type': 'Brand',
      name: 'InBlackM',
    },
    offers: {
      '@type': 'Offer',
      url: `${siteUrl}/${locale}/products/${product.slug}`,
      priceCurrency: 'THB',
      price: satangToDecimalString(product.price_satang),
      availability: outOfStock
        ? 'https://schema.org/OutOfStock'
        : 'https://schema.org/InStock',
    },
  };

  return (
    <div className="stack-md">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />

      <div>
        <Link href={`/${locale}`} className="btn btn-ghost">
          ← {st.backToCatalog}
        </Link>
      </div>

      <article className="card grid-2">
        <div className="stack-md">
          <div className="meta-row">
            <span className="mono muted">{product.sku}</span>
            {product.max_per_order !== null && (
              <span className="badge badge-neutral">{t.limitPerOrder(product.max_per_order)}</span>
            )}
            {product.max_per_email !== null && (
              <span className="badge badge-neutral">{t.limitPerEmail(product.max_per_email)}</span>
            )}
          </div>

          <h1 className="hero-title wrap-anywhere">{product.name}</h1>

          <LiveProductStock
            slug={product.slug}
            initialStock={product.stock}
            locale={locale}
          />

          <p className="muted">{st.heroSubtitle}</p>
        </div>

        <aside className="surface stack-md">
          <div>
            <p className="product-price tabular" style={{ fontSize: '2rem' }}>
              {formatSatangToBaht(product.price_satang)}
            </p>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              {st.priceInclVat}
            </p>
          </div>

          {!outOfStock ? (
            <Link
              href={`/${locale}/checkout?sku=${encodeURIComponent(product.sku)}`}
              className="btn btn-primary"
              style={{ width: '100%' }}
            >
              {st.proceedToCheckout}
            </Link>
          ) : (
            <button type="button" className="btn btn-secondary" disabled style={{ width: '100%' }}>
              {t.outOfStock}
            </button>
          )}
        </aside>
      </article>
    </div>
  );
}