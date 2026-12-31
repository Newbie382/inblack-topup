export interface Product {
  sku: string;
  slug: string;
  name: string;
  price_satang: number;
  stock: number | null;
  max_per_order: number | null;
  max_per_email: number | null;
  is_active?: boolean;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status: number;
  code: string;
  detail: string;
  instance?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly retryAfter?: number;

  constructor(problem: ProblemDetails, retryAfter?: number) {
    super(problem.detail || problem.title || problem.code);
    this.status = problem.status;
    this.code = problem.code;
    this.detail = problem.detail;
    this.retryAfter = retryAfter;
  }
}

export const PUBLIC_API_BASE = process.env.NEXT_PUBLIC_API_URL || '';
export const INTERNAL_API_BASE =
  process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://proxy';

const CSRF_STORAGE_KEY = 'inblack_csrf_token';

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const prefix = `${name}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return '';
}

export function saveCsrfToken(token: string | undefined): void {
  if (typeof window === 'undefined') return;
  if (token) {
    window.localStorage.setItem(CSRF_STORAGE_KEY, token);
    window.sessionStorage.setItem(CSRF_STORAGE_KEY, token);
  } else {
    window.localStorage.removeItem(CSRF_STORAGE_KEY);
    window.sessionStorage.removeItem(CSRF_STORAGE_KEY);
  }
}

export function getCsrfToken(): string {
  if (typeof window === 'undefined') return '';
  return (
    window.localStorage.getItem(CSRF_STORAGE_KEY) ||
    window.sessionStorage.getItem(CSRF_STORAGE_KEY) ||
    readCookie('inblack_csrf') ||
    readCookie('csrf_token') ||
    readCookie('XSRF-TOKEN') ||
    ''
  );
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { csrf?: boolean } = {}
): Promise<T> {
  const { csrf = false, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);

  if (csrf && rest.credentials !== 'omit') {
    const token = getCsrfToken();
    if (token) headers.set('X-CSRF-Token', token);
  }

  const resp = await fetch(`${PUBLIC_API_BASE}${path}`, {
    credentials: 'include',
    ...rest,
    headers,
  });

  const retryAfterHeader = resp.headers.get('Retry-After');
  const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : undefined;

  if (!resp.ok) {
    let problem: ProblemDetails = {
      status: resp.status,
      code: 'HTTP_ERROR',
      detail: resp.statusText || 'Request failed',
    };
    try {
      const parsed = (await resp.json()) as Partial<ProblemDetails>;
      problem = {
        ...problem,
        ...parsed,
        status: resp.status,
        code: parsed.code || 'HTTP_ERROR',
        detail: parsed.detail || parsed.title || problem.detail,
      };
    } catch {
      // keep fallback problem details
    }
    throw new ApiError(problem, retryAfter);
  }

  return (await resp.json()) as T;
}

// Fallback สำหรับ Build Time เมื่อยังไม่รัน proxy (ไม่ให้ docker compose up --build พัง)
export const SEED_FALLBACK_PRODUCTS: Product[] = [
  { sku: 'DIAMOND-1000', slug: 'diamond-1000', name: '1,000 Diamonds', price_satang: 34900, stock: null, max_per_order: null, max_per_email: null },
  { sku: 'DIAMOND-5000', slug: 'diamond-5000', name: '5,000 Diamonds', price_satang: 159000, stock: null, max_per_order: null, max_per_email: null },
  { sku: 'MONTHLY-PASS', slug: 'monthly-pass', name: 'Monthly Pass', price_satang: 17900, stock: null, max_per_order: 1, max_per_email: null },
  { sku: 'FLASH-SKIN-01', slug: 'flash-skin-01', name: 'Limited Skin (Flash Sale)', price_satang: 9900, stock: 100, max_per_order: null, max_per_email: 2 },
];

export async function fetchServerProducts(revalidateSeconds = 15): Promise<Product[]> {
  try {
    const resp = await fetch(`${INTERNAL_API_BASE}/api/v1/products`, {
      next: { revalidate: revalidateSeconds },
    });
    if (!resp.ok) return SEED_FALLBACK_PRODUCTS;
    return (await resp.json()) as Product[];
  } catch {
    return SEED_FALLBACK_PRODUCTS;
  }
}

export async function fetchServerProductBySlug(slug: string): Promise<Product | null> {
  try {
    const resp = await fetch(`${INTERNAL_API_BASE}/api/v1/products/${encodeURIComponent(slug)}`, {
      next: { revalidate: 10 },
    });
    if (resp.status === 404) return null;
    if (!resp.ok) return SEED_FALLBACK_PRODUCTS.find((p) => p.slug === slug) ?? null;
    return (await resp.json()) as Product;
  } catch {
    return SEED_FALLBACK_PRODUCTS.find((p) => p.slug === slug) ?? null;
  }
}