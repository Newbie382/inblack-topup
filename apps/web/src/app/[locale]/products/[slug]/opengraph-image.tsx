import { ImageResponse } from 'next/og';
import { fetchServerProductBySlug } from '@/lib/api';

export const runtime = 'nodejs';
export const alt = 'InBlackM Top-Up Product';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

function formatThbPlain(satang: number): string {
  const value = BigInt(satang);
  const baht = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (value % 100n).toString().padStart(2, '0');
  return `THB ${baht}.${fraction}`;
}

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { slug } = await params;
  const product = await fetchServerProductBySlug(slug);

  const title = product ? product.name.slice(0, 64) : 'InBlackM Top-Up Package';
  const sku = product ? product.sku : 'INBLACKM';
  const priceText = product ? formatThbPlain(product.price_satang) : '';
  const stockBadge =
    !product || product.stock === null
      ? 'IN STOCK'
      : product.stock > 0
        ? `FLASH SALE · ${product.stock} LEFT`
        : 'OUT OF STOCK';
  const stockColor =
    product && product.stock !== null && product.stock <= 0 ? '#F87171' : '#4ADE80';
  const stockBg =
    product && product.stock !== null && product.stock <= 0 ? '#2E1014' : '#0D2918';

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          backgroundColor: '#09090B',
          color: '#FAFAFA',
          padding: '64px',
          border: '6px solid #DC2626',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '9999px',
                backgroundColor: '#DC2626',
              }}
            />
            <span style={{ fontSize: '30px', fontWeight: 700, color: '#FAFAFA' }}>
              InBlackM Top-Up
            </span>
          </div>
          <div
            style={{
              display: 'flex',
              padding: '10px 20px',
              borderRadius: '9999px',
              backgroundColor: stockBg,
              color: stockColor,
              fontSize: '22px',
              fontWeight: 700,
            }}
          >
            {stockBadge}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <span style={{ fontSize: '24px', color: '#F87171', fontWeight: 600 }}>{sku}</span>
          <div style={{ display: 'flex', fontSize: '64px', fontWeight: 700, lineHeight: 1.15 }}>
            {title}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            borderTop: '2px solid #2A2A32',
            paddingTop: '28px',
          }}
        >
          <span style={{ fontSize: '52px', fontWeight: 700, color: '#F87171' }}>
            {priceText}
          </span>
          <span style={{ fontSize: '24px', color: '#A1A1AA' }}>VAT 7% included</span>
        </div>
      </div>
    ),
    { ...size }
  );
}