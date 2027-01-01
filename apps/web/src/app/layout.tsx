import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Navbar } from '@/components/Navbar';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/noto-sans-thai/400.css';
import '@fontsource/noto-sans-thai/500.css';
import '@fontsource/noto-sans-thai/600.css';
import '@fontsource/noto-sans-thai/700.css';
import './globals.css';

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
    <html lang="th" data-theme={theme}>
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