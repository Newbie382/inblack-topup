import Link from 'next/link';

export default function LocaleNotFound() {
  return (
    <section className="card stack-md">
      <h1 className="section-title">ไม่พบหน้าที่ต้องการ (404)</h1>
      <p className="muted">ลิงก์นี้อาจถูกย้ายหรือไม่มีอยู่ในระบบ</p>
      <div>
        <Link href="/th" className="btn btn-primary">
          กลับหน้าแรก
        </Link>
      </div>
    </section>
  );
}