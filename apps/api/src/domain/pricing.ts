export type PaymentMethod = 'PROMPTPAY' | 'TRUEMONEY' | 'CARD';

export interface PriceItemInput {
  priceSatang: number;
  qty: number;
}

export interface VoucherInput {
  type: 'PERCENT' | 'FLAT';
  value: number; // PERCENT = 10 (คือ 10%), FLAT = 2000 (คือ 20.00 บาท = 2000 สตางค์)
  maxDiscountSatang: number | null;
  minSubtotalSatang: number;
}

export interface PriceResult {
  subtotal: number;
  discount: number;
  net: number;
  fee: number;
  total: number;
  vat: number;
}

function assertNonNegativeInt(value: number, fieldName: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative safe integer (satang)`);
  }
  return BigInt(value);
}

export function calculateOrderPrice(
  items: PriceItemInput[],
  voucher: VoucherInput | null,
  paymentMethod: PaymentMethod
): PriceResult {
  if (items.length === 0) {
    throw new Error('Order must contain at least one item');
  }

  // 1. subtotal = ผลรวม (ราคา x จำนวน)
  let subtotal = 0n;
  for (const item of items) {
    const price = assertNonNegativeInt(item.priceSatang, 'priceSatang');
    const qty = assertNonNegativeInt(item.qty, 'qty');
    if (qty === 0n) {
      throw new Error('Item qty must be at least 1');
    }
    subtotal += price * qty;
  }

  // 2. discount = เปอร์เซ็นต์ปัดลงแล้วจำกัดด้วยเพดาน (ตรวจยอดขั้นต่ำจาก subtotal)
  let discount = 0n;
  if (voucher) {
    const minSub = assertNonNegativeInt(voucher.minSubtotalSatang, 'minSubtotalSatang');
    const val = assertNonNegativeInt(voucher.value, 'voucher.value');

    if (subtotal >= minSub) {
      if (voucher.type === 'PERCENT') {
        // BigInt division ปัดลง (floor) สำหรับจำนวนไม่ติดลบโดยไม่มี float
        discount = (subtotal * val) / 100n;
        if (voucher.maxDiscountSatang !== null) {
          const cap = assertNonNegativeInt(voucher.maxDiscountSatang, 'maxDiscountSatang');
          if (discount > cap) {
            discount = cap;
          }
        }
      } else {
        discount = val > subtotal ? subtotal : val;
      }
    }
  }

  // 3. net = subtotal - discount
  const net = subtotal - discount;

  // 4. fee คิดจาก net (ปัดขึ้นเป็นสตางค์ด้วย Integer Math 100%)
  let fee = 0n;
  if (paymentMethod === 'PROMPTPAY') {
    fee = 0n;
  } else if (paymentMethod === 'TRUEMONEY') {
    // 1.5% = 15 / 1000 ปัดขึ้น: (net * 15 + 999) / 1000
    fee = (net * 15n + 999n) / 1000n;
  } else if (paymentMethod === 'CARD') {
    // 2.9% = 29 / 1000 ปัดขึ้น + 300 สตางค์ (3.00 บาท)
    fee = (net * 29n + 999n) / 1000n + 300n;
  }

  // 5. total = net + fee
  const total = net + fee;

  // 6. vat = total - round_half_up(total * 100 / 107)
  const numerator = total * 100n;
  const quotient = numerator / 107n;
  const remainder = numerator % 107n;
  // round_half_up: ปัดขึ้นเมื่อ remainder / 107 >= 0.5 หรือก็คือ remainder * 2 >= 107
  const preVat = quotient + (remainder * 2n >= 107n ? 1n : 0n);
  const vat = total - preVat;

  return {
    subtotal: Number(subtotal),
    discount: Number(discount),
    net: Number(net),
    fee: Number(fee),
    total: Number(total),
    vat: Number(vat),
  };
}