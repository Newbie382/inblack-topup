export type PaymentMethod = "PROMPTPAY" | "TRUEMONEY" | "CARD";

export interface PriceItemInput {
  priceSatang: number;
  qty: number;
}

export interface VoucherInput {
  type: "PERCENT" | "FLAT";
  value: number; // PERCENT = 10 (คือ 10%), FLAT = 2000 (คือ 20.00 บาท = 2000 สตางค์)
  maxDiscountSatang: number | null;
  minSubtotalSatang: number;
}

export interface VoucherRule extends VoucherInput {
  code: string;
}

export interface PriceResult {
  subtotal: number;
  discount: number;
  net: number;
  fee: number;
  total: number;
  vat: number;
}

export const KNOWN_VOUCHERS: Record<string, VoucherRule> = {
  SAVE10: {
    code: "SAVE10",
    type: "PERCENT",
    value: 10,
    maxDiscountSatang: 5000,
    minSubtotalSatang: 20000,
  },
  FLAT20: {
    code: "FLAT20",
    type: "FLAT",
    value: 2000,
    maxDiscountSatang: null,
    minSubtotalSatang: 10000,
  },
};

function assertNonNegativeInt(value: number, fieldName: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `${fieldName} must be a non-negative safe integer (satang)`,
    );
  }
  return BigInt(value);
}

export function calculateOrderPrice(
  items: PriceItemInput[],
  voucher: VoucherInput | null,
  paymentMethod: PaymentMethod,
): PriceResult {
  // ฝั่ง UI รองรับตะกร้าว่างชั่วคราวตอนผู้ใช้กดลบสินค้าออกหมด เพื่อแสดง ฿0.00 แทนการ throw
  if (items.length === 0) {
    return {
      subtotal: 0,
      discount: 0,
      net: 0,
      fee: 0,
      total: 0,
      vat: 0,
    };
  }

  // 1. subtotal = ผลรวม (ราคา x จำนวน)
  let subtotal = 0n;
  for (const item of items) {
    const price = assertNonNegativeInt(item.priceSatang, "priceSatang");
    const qty = assertNonNegativeInt(item.qty, "qty");
    if (qty === 0n) {
      throw new Error("Item qty must be at least 1");
    }
    subtotal += price * qty;
  }

  // 2. discount = เปอร์เซ็นต์ปัดลงแล้วจำกัดด้วยเพดาน (ตรวจยอดขั้นต่ำจาก subtotal)
  let discount = 0n;
  if (voucher) {
    const minSub = assertNonNegativeInt(
      voucher.minSubtotalSatang,
      "minSubtotalSatang",
    );
    const val = assertNonNegativeInt(voucher.value, "voucher.value");
    if (voucher.type === "PERCENT" && val > 100n) {
      throw new Error("Percent voucher must not exceed 100");
    }

    if (subtotal >= minSub) {
      if (voucher.type === "PERCENT") {
        discount = (subtotal * val) / 100n;
        if (voucher.maxDiscountSatang !== null) {
          const cap = assertNonNegativeInt(
            voucher.maxDiscountSatang,
            "maxDiscountSatang",
          );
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
  if (paymentMethod === "PROMPTPAY") {
    fee = 0n;
  } else if (paymentMethod === "TRUEMONEY") {
    fee = (net * 15n + 999n) / 1000n;
  } else if (paymentMethod === "CARD") {
    fee = (net * 29n + 999n) / 1000n + 300n;
  } else {
    throw new Error(`Unsupported payment method: ${String(paymentMethod)}`);
  }

  // 5. total = net + fee
  const total = net + fee;

  // 6. vat = total - round_half_up(total * 100 / 107)
  const numerator = total * 100n;
  const quotient = numerator / 107n;
  const remainder = numerator % 107n;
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

// แปลงสตางค์เป็นข้อความบาทด้วย BigInt 100% (ไม่ใช้ float)
export function formatSatangToBaht(satangInput: number | bigint): string {
  const raw =
    typeof satangInput === "bigint" ? satangInput : BigInt(satangInput);
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const baht = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const satang = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}฿${baht}.${satang}`;
}
