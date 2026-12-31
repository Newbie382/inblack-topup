import { ImageResponse } from 'next/og';

export const runtime = 'nodejs';
export const size = {
  width: 32,
  height: 32,
};
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#09090B',
          borderRadius: '6px',
          border: '2px solid #DC2626',
          color: '#FAFAFA',
          fontSize: '18px',
          fontWeight: 700,
          fontFamily: 'sans-serif',
        }}
      >
        IB
      </div>
    ),
    { ...size }
  );
}