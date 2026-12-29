export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!user || !domain) return '***';
  const visible = user.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function maskGameUid(uid: string): string {
  if (uid.length <= 4) return '****';
  return `${uid.slice(0, 2)}****${uid.slice(-2)}`;
}

export function logJson(level: 'info' | 'warn' | 'error', data: Record<string, unknown>): void {
  const safeData = { ...data };
  if (typeof safeData.email === 'string') safeData.email = maskEmail(safeData.email);
  if (typeof safeData.game_uid === 'string') safeData.game_uid = maskGameUid(safeData.game_uid);

  console.log(JSON.stringify({
    level,
    timestamp: new Date().toISOString(),
    ...safeData,
  }));
}