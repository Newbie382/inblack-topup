import { describe, it, expect } from 'vitest';
import { calculateOrderPrice } from '../../apps/api/src/domain/pricing';
import { generateOrderId, isValidOrderId } from '../../apps/api/src/domain/orderId';

describe('Unit: Order ID Checksum (mod 997)', () => {
  it('accepts valid example ORD-2587965432159-229 and rejects invalid ORD-2587965432159-458', () => {
    expect(isValidOrderId('ORD-2587965432159-229')).toBe(true);
    expect(isValidOrderId('ORD-2587965432159-458')).toBe(false);
    expect(isValidOrderId('ORD-123-001')).toBe(false);
    expect(isValidOrderId('')).toBe(false);
  });

  it('generates unique random 13-digit order IDs with valid checksums', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const id = generateOrderId();
      expect(id).toMatch(/^ORD-\d{13}-\d{3}$/);
      expect(isValidOrderId(id)).toBe(true);
      generated.add(id);
    }
    expect(generated.size).toBe(100);
  });
});

describe('Unit: Integer Satang Pricing Engine (Section 5.2)', () => {
  const SAVE10 = {
    code: 'SAVE10',
    type: 'PERCENT' as const,
    value: 10,
    maxDiscountSatang: 5000,
    minSubtotalSatang: 20000,
  };
  const FLAT20 = {
    code: 'FLAT20',
    type: 'FLAT' as const,
    value: 2000,
    maxDiscountSatang: null,
    minSubtotalSatang: 10000,
  };

  it('Case 1: DIAMOND-1000 x2, SAVE10, CARD', () => {
    const res = calculateOrderPrice(
      [{ priceSatang: 34900, qty: 2 }],
      SAVE10,
      'CARD'
    );
    expect(res).toEqual({
      subtotal: 69800,
      discount: 5000,
      net: 64800,
      fee: 2180,
      total: 66980,
      vat: 4382,
    });
  });

  it('Case 2: MONTHLY-PASS x1 + FLASH-SKIN-01 x1, FLAT20, TRUEMONEY', () => {
    const res = calculateOrderPrice(
      [
        { priceSatang: 17900, qty: 1 },
        { priceSatang: 9900, qty: 1 },
      ],
      FLAT20,
      'TRUEMONEY'
    );
    expect(res).toEqual({
      subtotal: 27800,
      discount: 2000,
      net: 25800,
      fee: 387,
      total: 26187,
      vat: 1713,
    });
  });

  it('Case 3: DIAMOND-5000 x1, SAVE10, PROMPTPAY', () => {
    const res = calculateOrderPrice(
      [{ priceSatang: 159000, qty: 1 }],
      SAVE10,
      'PROMPTPAY'
    );
    expect(res).toEqual({
      subtotal: 159000,
      discount: 5000,
      net: 154000,
      fee: 0,
      total: 154000,
      vat: 10075,
    });
  });

  it('Edge cases: TrueMoney ceiling rounding & Card ceiling + 300 satang & zero-float integer output', () => {
    const tm = calculateOrderPrice(
      [{ priceSatang: 9900, qty: 1 }],
      null,
      'TRUEMONEY'
    );
    expect(tm.fee).toBe(149);
    expect(Number.isInteger(tm.vat)).toBe(true);

    const card = calculateOrderPrice(
      [{ priceSatang: 9900, qty: 1 }],
      null,
      'CARD'
    );
    expect(card.fee).toBe(588);
    expect(Number.isInteger(card.vat)).toBe(true);
  });
});