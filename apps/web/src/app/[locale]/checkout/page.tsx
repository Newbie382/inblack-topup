import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { fetchServerProducts } from '@/lib/api';
import { isValidLocale, type Locale } from '@/lib/i18n';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';
import { CheckoutClient } from '@/components/CheckoutClient';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const validLocale: Locale = isValidLocale(locale) ? locale : 'th';
  return {
    title: STOREFRONT_TEXT[validLocale].checkoutTitle,
    robots: { index: false, follow: false },
  };
}

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ sku?: string }>;
}) {
  const { locale } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  const sp = await searchParams;
  const products = await fetchServerProducts(10);

  return (
    <CheckoutClient
      locale={locale}
      products={products}
      initialSku={sp.sku}
    />
  );
}