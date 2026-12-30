import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Noto_Sans_Thai, Inter, JetBrains_Mono } from 'next/font/google';
import { Navbar } from '@/components/Navbar';
import './globals.css';

const notoSansThai = Noto_Sans_Thai({
  subsets: ['thai', 'latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-noto-thai',
});

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-inter',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-jetbrains-mono',
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost'),
  title: {
    default: 'InBlackM Top-Up Platform',
    template: '%s | InBlackM Top-Up',
  },
  description: 'ระบบเติมเกมและแพ็กเกจอย่างมั่นใจ ถูกต้องทุกสตางค์ พร้อมติดตามสถานะแบบ Real-time',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const theme = cookieStore.get('inblack_theme')?.value === 'dark' ? 'dark' : 'light';

  return (
    <html
      lang="th"
      data-theme={theme}
      className={`${notoSansThai.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body>
        <a href="#main-content" className="skip-link">
          ข้ามไปยังเนื้อหาหลัก
        </a>
        <Navbar initialTheme={theme} />
        <main id="main-content" className="container" style={{ paddingBlock: 'var(--space-6)' }}>
          {children}
        </main>
      </body>
    </html>
  );
}