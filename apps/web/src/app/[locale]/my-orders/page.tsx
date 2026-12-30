import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidLocale, type Locale } from '@/lib/i18n';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';
import { MyOrdersClient } from '@/components/MyOrdersClient';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const validLocale: Locale = isValidLocale(locale) ? locale : 'th';
  return {
    title: STOREFRONT_TEXT[validLocale].myOrdersTitle,
    robots: { index: false, follow: false },
  };
}

export default async function MyOrdersPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  return <MyOrdersClient locale={locale} />;
}