export type AdminRole = 'viewer' | 'support' | 'finance' | 'superadmin';

export interface AdminProfile {
  email: string;
  role: AdminRole;
}

const ADMIN_STORAGE_KEY = 'inblack_admin_profile';

const ROLE_RANK: Record<AdminRole, number> = {
  viewer: 1,
  support: 2,
  finance: 3,
  superadmin: 4,
};

export function isAdminRole(value: unknown): value is AdminRole {
  return value === 'viewer' || value === 'support' || value === 'finance' || value === 'superadmin';
}

export function hasMinRole(current: AdminRole | undefined, required: AdminRole): boolean {
  if (!current) return false;
  return ROLE_RANK[current] >= ROLE_RANK[required];
}

export function saveAdminProfile(profile: AdminProfile | null): void {
  if (typeof window === 'undefined') return;
  if (profile) {
    window.sessionStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(profile));
  } else {
    window.sessionStorage.removeItem(ADMIN_STORAGE_KEY);
  }
}

export function getAdminProfile(): AdminProfile | null {
  if (typeof window === 'undefined') return null;
  const raw = window.sessionStorage.getItem(ADMIN_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AdminProfile>;
    if (typeof parsed.email === 'string' && isAdminRole(parsed.role)) {
      return { email: parsed.email, role: parsed.role };
    }
    return null;
  } catch {
    return null;
  }
}

// แปลงสตริงจำนวนบาท (เช่น "349", "349.5", "349.50") เป็นจำนวนเต็มสตางค์ด้วย BigInt 100% (ไม่มี float)
export function parseBahtStringToSatang(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const bahtPart = BigInt(match[1]);
  const satangPart = BigInt((match[2] ?? '').padEnd(2, '0'));
  const totalSatang = bahtPart * 100n + satangPart;
  if (totalSatang > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(totalSatang);
}

export function formatSatangInputString(satang: number): string {
  if (!Number.isSafeInteger(satang) || satang < 0) return '0.00';
  const val = BigInt(satang);
  const baht = (val / 100n).toString();
  const frac = (val % 100n).toString().padStart(2, '0');
  return `${baht}.${frac}`;
}

export function formatAdminDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('th-TH', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(d);
}