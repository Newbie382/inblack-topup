'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError, type Product } from '@/lib/api';
import { formatSatangInputString, parseBahtStringToSatang } from '@/lib/adminSession';
import { formatSatangToBaht } from '@/lib/money';
import { AdminShell } from '@/components/AdminShell';

interface ProductDraft {
  name: string;
  priceBaht: string;
  stock: string;
  isActive: boolean;
}

function CatalogManagerContent() {
  const [products, setProducts] = useState<Product[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ProductDraft>>({});
  const [loading, setLoading] = useState(true);
  const [savingSku, setSavingSku] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Create Voucher form
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherType, setVoucherType] = useState<'PERCENT' | 'FLAT'>('PERCENT');
  const [voucherValue, setVoucherValue] = useState('10');
  const [maxDiscountBaht, setMaxDiscountBaht] = useState('50.00');
  const [minSubtotalBaht, setMinSubtotalBaht] = useState('200.00');
  const [maxTotalUses, setMaxTotalUses] = useState('100');
  const [maxPerEmail, setMaxPerEmail] = useState('1');
  const [creatingVoucher, setCreatingVoucher] = useState(false);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiFetch<Product[]>('/api/v1/products');
      setProducts(list);
      const nextDrafts: Record<string, ProductDraft> = {};
      for (const p of list) {
        nextDrafts[p.sku] = {
          name: p.name,
          priceBaht: formatSatangInputString(p.price_satang),
          stock: p.stock === null ? '' : String(p.stock),
          isActive: p.is_active !== false,
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถโหลดรายการสินค้าได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const saveProduct = async (sku: string) => {
    const draft = drafts[sku];
    if (!draft) return;
    const priceSatang = parseBahtStringToSatang(draft.priceBaht);
    if (priceSatang === null || priceSatang <= 0) {
      setError(`ราคาของ ${sku} ไม่ถูกต้อง (กรอกเป็นบาททศนิยมไม่เกิน 2 ตำแหน่ง)`);
      return;
    }

    const stockVal = draft.stock.trim() === '' ? null : Number.parseInt(draft.stock.trim(), 10);
    if (stockVal !== null && (!Number.isSafeInteger(stockVal) || stockVal < 0)) {
      setError(`จำนวนสต็อกของ ${sku} ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป หรือเว้นว่างหากไม่จำกัด`);
      return;
    }

    setSavingSku(sku);
    setError('');
    setMessage('');
    try {
      await apiFetch(`/api/v1/admin/products/${encodeURIComponent(sku)}`, {
        method: 'PATCH',
        csrf: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draft.name.trim(),
          price_satang: priceSatang,
          stock: stockVal,
          is_active: draft.isActive,
        }),
      });
      setMessage(`บันทึกข้อมูลสินค้า ${sku} (${formatSatangToBaht(priceSatang)}) เรียบร้อยแล้ว`);
      await loadProducts();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : `ไม่สามารถอัปเดต ${sku} ได้`);
    } finally {
      setSavingSku('');
    }
  };

  const handleCreateVoucher = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMessage('');

    const valueInt =
      voucherType === 'PERCENT'
        ? Number.parseInt(voucherValue.trim(), 10)
        : parseBahtStringToSatang(voucherValue);
    const minSubSatang = parseBahtStringToSatang(minSubtotalBaht);
    const maxDiscSatang =
      voucherType === 'PERCENT' && maxDiscountBaht.trim()
        ? parseBahtStringToSatang(maxDiscountBaht)
        : null;

    if (valueInt === null || !Number.isSafeInteger(valueInt) || valueInt <= 0 || minSubSatang === null) {
      setError('กรุณาตรวจสอบค่าส่วนลดและยอดขั้นต่ำให้ถูกต้อง');
      return;
    }

    setCreatingVoucher(true);
    try {
      await apiFetch('/api/v1/admin/vouchers', {
        method: 'POST',
        csrf: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: voucherCode.trim().toUpperCase(),
          type: voucherType,
          value: valueInt,
          max_discount_satang: maxDiscSatang,
          min_subtotal_satang: minSubSatang,
          max_total_uses: maxTotalUses.trim() ? Number.parseInt(maxTotalUses, 10) : null,
          max_per_email: maxPerEmail.trim() ? Number.parseInt(maxPerEmail, 10) : null,
        }),
      });
      setMessage(`สร้างโค้ดส่วนลด ${voucherCode.trim().toUpperCase()} เรียบร้อยแล้ว`);
      setVoucherCode('');
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'ไม่สามารถสร้างโค้ดส่วนลดได้');
    } finally {
      setCreatingVoucher(false);
    }
  };

  return (
    <div className="stack-md">
      <div>
        <h1 className="hero-title">จัดการสินค้าและโค้ดส่วนลด</h1>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          สิทธิ์ Superadmin เท่านั้น — การแก้ไขราคาจะไม่กระทบออเดอร์เดิมที่ถูก Snapshot ราคาไว้แล้ว
        </p>
      </div>

      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <section className="card stack-md">
        <h2 className="section-title">รายการสินค้า</h2>
        {loading ? (
          <div className="skeleton" style={{ height: 140 }} />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>ชื่อสินค้า</th>
                  <th>ราคา (บาท)</th>
                  <th>สต็อก (ว่าง = ไม่จำกัด)</th>
                  <th>เปิดขาย</th>
                  <th>บันทึก</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => {
                  const d = drafts[p.sku];
                  if (!d) return null;
                  return (
                    <tr key={p.sku}>
                      <td className="mono">{p.sku}</td>
                      <td>
                        <input
                          type="text"
                          className="input"
                          aria-label={`ชื่อสินค้า ${p.sku}`}
                          value={d.name}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [p.sku]: { ...d, name: e.target.value },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          inputMode="decimal"
                          className="input mono"
                          aria-label={`ราคา ${p.sku}`}
                          value={d.priceBaht}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [p.sku]: { ...d, priceBaht: e.target.value },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="input mono"
                          aria-label={`สต็อก ${p.sku}`}
                          value={d.stock}
                          placeholder="ไม่จำกัด"
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [p.sku]: { ...d, stock: e.target.value },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`เปิดขาย ${p.sku}`}
                          checked={d.isActive}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [p.sku]: { ...d, isActive: e.target.checked },
                            }))
                          }
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={savingSku === p.sku}
                          onClick={() => void saveProduct(p.sku)}
                        >
                          {savingSku === p.sku ? 'กำลังบันทึก...' : 'บันทึก'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form onSubmit={handleCreateVoucher} className="card form-stack">
        <h2 className="section-title">สร้างโค้ดส่วนลดใหม่</h2>
        <div className="filter-grid">
          <div className="field">
            <label htmlFor="v-code" className="field-label">
              รหัสโค้ด
            </label>
            <input
              id="v-code"
              type="text"
              className="input mono"
              required
              value={voucherCode}
              onChange={(e) => setVoucherCode(e.target.value)}
              placeholder="PROMO50"
            />
          </div>

          <div className="field">
            <label htmlFor="v-type" className="field-label">
              ประเภทส่วนลด
            </label>
            <select
              id="v-type"
              className="select"
              value={voucherType}
              onChange={(e) => setVoucherType(e.target.value as 'PERCENT' | 'FLAT')}
            >
              <option value="PERCENT">PERCENT (%)</option>
              <option value="FLAT">FLAT (บาท)</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="v-value" className="field-label">
              {voucherType === 'PERCENT' ? 'เปอร์เซ็นต์ลด (%)' : 'จำนวนเงินลด (บาท)'}
            </label>
            <input
              id="v-value"
              type="text"
              className="input mono"
              required
              value={voucherValue}
              onChange={(e) => setVoucherValue(e.target.value)}
            />
          </div>

          {voucherType === 'PERCENT' && (
            <div className="field">
              <label htmlFor="v-max-disc" className="field-label">
                เพดานส่วนลดสูงสุด (บาท)
              </label>
              <input
                id="v-max-disc"
                type="text"
                className="input mono"
                value={maxDiscountBaht}
                onChange={(e) => setMaxDiscountBaht(e.target.value)}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="v-min-sub" className="field-label">
              ยอดสินค้าขั้นต่ำ (บาท)
            </label>
            <input
              id="v-min-sub"
              type="text"
              className="input mono"
              required
              value={minSubtotalBaht}
              onChange={(e) => setMinSubtotalBaht(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="v-max-uses" className="field-label">
              จำกัดครั้งทั้งระบบ
            </label>
            <input
              id="v-max-uses"
              type="number"
              min={1}
              className="input mono"
              value={maxTotalUses}
              onChange={(e) => setMaxTotalUses(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="v-max-email" className="field-label">
              จำกัดครั้งต่ออีเมล
            </label>
            <input
              id="v-max-email"
              type="number"
              min={1}
              className="input mono"
              value={maxPerEmail}
              onChange={(e) => setMaxPerEmail(e.target.value)}
            />
          </div>
        </div>

        <div>
          <button type="submit" className="btn btn-primary" disabled={creatingVoucher}>
            {creatingVoucher ? 'กำลังสร้างโค้ด...' : 'สร้างโค้ดส่วนลด'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function AdminCatalogPage() {
  return <AdminShell requiredRole="superadmin">{() => <CatalogManagerContent />}</AdminShell>;
}