import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidLocale, type Locale } from '@/lib/i18n';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';
import { OrderTrackingClient } from '@/components/OrderTrackingClient';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const validLocale: Locale = isValidLocale(locale) ? locale : 'th';
  return {
    title: STOREFRONT_TEXT[validLocale].trackingTitle,
    robots: { index: false, follow: false },
  };
}

export default async function TrackingPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ order_id?: string }>;
}) {
  const { locale } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  const sp = await searchParams;
  return (
    <OrderTrackingClient
      locale={locale}
      initialOrderId={sp.order_id ?? ''}
    />
  );
}