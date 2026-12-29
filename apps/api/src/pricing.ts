export type PaymentMethod = 'PROMPTPAY' | 'TRUEMONEY' | 'CARD';

export interface PriceResult {
  subtotal: number;
  discount: number;
  net: number;
  fee: number;
  total: number;
  vat: number;
}

export function calculateOrderPrice(
  items: { priceSatang: number; qty: number }[],
  voucher: { type: 'PERCENT' | 'FLAT'; value: number; maxDiscountSatang: number | null; minSubtotalSatang: number } | null,
  paymentMethod: PaymentMethod
): PriceResult {
  // 1. subtotal
  const subtotal = items.reduce((sum, item) => sum + item.priceSatang * item.qty, 0);

  // 2. discount (เปอร์เซ็นต์ปัดลงด้วย integer division)
  let discount = 0;
  if (voucher && subtotal >= voucher.minSubtotalSatang) {
    if (voucher.type === 'PERCENT') {
      discount = Math.floor((subtotal * voucher.value) / 100);
      if (voucher.maxDiscountSatang !== null && discount > voucher.maxDiscountSatang) {
        discount = voucher.maxDiscountSatang;
      }
    } else {
      discount = Math.min(voucher.value, subtotal);
    }
  }

  // 3. net
  const net = subtotal - discount;

  // 4. fee (ปัดขึ้นเป็นสตางค์ด้วย integer math เท่านั้น ห้ามใช้ float!)
  let fee = 0;
  if (paymentMethod === 'TRUEMONEY') {
    // 1.5% = 15 / 1000 ปัดขึ้น: floor((net * 15 + 999) / 1000)
    fee = Math.floor((net * 15 + 999) / 1000);
  } else if (paymentMethod === 'CARD') {
    // 2.9% = 29 / 1000 ปัดขึ้น + 300 สตางค์
    fee = Math.floor((net * 29 + 999) / 1000) + 300;
  }

  // 5. total
  const total = net + fee;

  // 6. vat = total - round_half_up(total * 100 / 107)
  // ใช้สูตร integer round_half_up: floor((total * 100 * 2 + 107) / (107 * 2))
  const preVat = Math.floor((total * 200 + 107) / 214);
  const vat = total - preVat;

  return { subtotal, discount, net, fee, total, vat };
}