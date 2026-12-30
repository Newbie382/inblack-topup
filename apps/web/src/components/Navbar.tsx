'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DICTIONARY, type Locale } from '@/lib/i18n';

interface NavbarProps {
  initialTheme: 'light' | 'dark';
}

export function Navbar({ initialTheme }: NavbarProps) {
  const pathname = usePathname() || '/th';
  const locale: Locale = pathname.startsWith('/en') ? 'en' : 'th';
  const otherLocale: Locale = locale === 'th' ? 'en' : 'th';
  const t = DICTIONARY[locale];

  const [theme, setTheme] = useState<'light' | 'dark'>(initialTheme);

  const toggleTheme = () => {
    const nextTheme = theme === 'light' ? 'dark' : 'light';
    setTheme(nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    document.cookie = `inblack_theme=${nextTheme}; path=/; max-age=31536000; SameSite=Lax`;
  };

  const switchedPath = pathname.startsWith('/th') || pathname.startsWith('/en')
    ? `/${otherLocale}${pathname.slice(3)}`
    : `/${otherLocale}`;

  return (
    <header className="navbar">
      <div className="container navbar-inner">
        <Link href={`/${locale}`} className="brand-mark">
          <span className="brand-dot" aria-hidden="true" />
          <span>{t.siteName}</span>
        </Link>

        <nav className="nav-links" aria-label="Main navigation">
          <Link href={`/${locale}`} className="btn btn-ghost">
            {t.navCatalog}
          </Link>
          <Link href={`/${locale}/tracking`} className="btn btn-ghost">
            {t.navTracking}
          </Link>
          <Link href={`/${locale}/my-orders`} className="btn btn-ghost">
            {t.navMyOrders}
          </Link>
          <Link href="/admin" className="btn btn-ghost">
            {t.navAdmin}
          </Link>
          <Link
            href={switchedPath}
            className="btn btn-secondary"
            aria-label={otherLocale === 'en' ? 'Switch to English' : 'เปลี่ยนเป็นภาษาไทย'}
          >
            {otherLocale.toUpperCase()}
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={toggleTheme}
            aria-pressed={theme === 'dark'}
            aria-label={theme === 'light' ? t.switchThemeDark : t.switchThemeLight}
          >
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
        </nav>
      </div>
    </header>
  );
}