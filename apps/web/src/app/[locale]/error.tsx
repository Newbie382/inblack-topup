'use client';

export default function LocaleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <section className="card stack-md" role="alert">
      <h1 className="section-title">ไม่สามารถโหลดหน้านี้ได้ / Failed to load page</h1>
      <p className="muted wrap-anywhere">{error.message || 'Unexpected error occurred.'}</p>
      <div>
        <button type="button" className="btn btn-primary" onClick={reset}>
          ลองใหม่อีกครั้ง / Retry
        </button>
      </div>
    </section>
  );
}