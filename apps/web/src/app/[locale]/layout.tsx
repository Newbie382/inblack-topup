import { notFound } from 'next/navigation';
import { isValidLocale } from '@/lib/i18n';
import { STOREFRONT_TEXT } from '@/lib/storefrontText';
import '../storefront.css';

export function generateStaticParams() {
  return [{ locale: 'th' }, { locale: 'en' }];
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isValidLocale(locale)) {
    notFound();
  }

  return (
    <div lang={locale}>
      {children}
      <footer className="page-footer">
        <span>{STOREFRONT_TEXT[locale].footerNote}</span>
        <span className="mono">InBlackM</span>
      </footer>
    </div>
  );
}