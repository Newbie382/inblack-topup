import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost';
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/th', '/en', '/th/products/', '/en/products/'],
        disallow: [
          '/admin',
          '/th/tracking',
          '/en/tracking',
          '/th/my-orders',
          '/en/my-orders',
          '/th/checkout',
          '/en/checkout',
          '/api/',
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}