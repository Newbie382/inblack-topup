import crypto from 'crypto';

export function generateOrderId(): string {
  // สุ่มตัวเลข 13 หลัก (1000000000000 ถึง 9999999999999) ห้ามเดาจากเวลา
  const num = crypto.randomInt(1_000_000_000_000, 10_000_000_000_000);
  const checksum = (num % 997).toString().padStart(3, '0');
  return `ORD-${num}-${checksum}`;
}

export function isValidOrderId(orderId: string): boolean {
  const match = /^ORD-(\d{13})-(\d{3})$/.exec(orderId);
  if (!match) return false;
  const num = BigInt(match[1]);
  const expected = Number(num % 997n).toString().padStart(3, '0');
  return match[2] === expected;
}