const ORDER_ID_REGEX = /^ORD-(\d{13})-(\d{3})$/;

export function isValidOrderId(input: string): boolean {
  const trimmed = input.trim();
  const match = ORDER_ID_REGEX.exec(trimmed);
  if (!match) return false;
  const digits = BigInt(match[1]);
  const expectedChecksum = (digits % 997n).toString().padStart(3, '0');
  return match[2] === expectedChecksum;
}