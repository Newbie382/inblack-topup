export type Locale = 'th' | 'en';

export function isValidLocale(value: string): value is Locale {
  return value === 'th' || value === 'en';
}

export const DICTIONARY = {
  th: {
    siteName: 'InBlackM Top-Up',
    tagline: 'เติมเกมและแพ็กเกจอย่างมั่นใจ ถูกต้องทุกสตางค์ สถานะอัปเดตสด',
    navCatalog: 'สินค้า',
    navTracking: 'ติดตามออเดอร์',
    navMyOrders: 'ออเดอร์ของฉัน',
    navAdmin: 'หลังบ้าน',
    skipToContent: 'ข้ามไปยังเนื้อหาหลัก',
    switchThemeLight: 'โหมดสว่าง',
    switchThemeDark: 'โหมดมืด',
    unlimitedStock: 'ไม่จำกัดจำนวน',
    flashStockLeft: (n: number) => `เหลือ ${n} ชิ้น`,
    outOfStock: 'สินค้าหมด',
    limitPerOrder: (n: number) => `จำกัด ${n} ชิ้นต่อออเดอร์`,
    limitPerEmail: (n: number) => `จำกัด ${n} ชิ้นต่ออีเมล`,
    buyNow: 'เลือกซื้อแพ็กเกจนี้',
    viewDetail: 'ดูรายละเอียด',
  },
  en: {
    siteName: 'InBlackM Top-Up',
    tagline: 'Reliable game top-up platform with satang-exact pricing and live tracking',
    navCatalog: 'Catalog',
    navTracking: 'Track Order',
    navMyOrders: 'My Orders',
    navAdmin: 'Admin',
    skipToContent: 'Skip to main content',
    switchThemeLight: 'Light mode',
    switchThemeDark: 'Dark mode',
    unlimitedStock: 'Unlimited stock',
    flashStockLeft: (n: number) => `${n} left`,
    outOfStock: 'Out of stock',
    limitPerOrder: (n: number) => `Limit ${n} per order`,
    limitPerEmail: (n: number) => `Limit ${n} per email`,
    buyNow: 'Top Up Now',
    viewDetail: 'View Details',
  },
} as const;