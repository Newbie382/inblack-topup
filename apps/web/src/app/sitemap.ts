import type { MetadataRoute } from 'next';
import { fetchServerProducts } from '@/lib/api';

export const revalidate = 60;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost';
  const products = await fetchServerProducts(60);
  const now = new Date();

  const entries: MetadataRoute.Sitemap = [
    {
      url: `${siteUrl}/th`,
      lastModified: now,
      changeFrequency: 'hourly',
      priority: 1,
      alternates: { languages: { th: `${siteUrl}/th`, en: `${siteUrl}/en` } },
    },
    {
      url: `${siteUrl}/en`,
      lastModified: now,
      changeFrequency: 'hourly',
      priority: 0.9,
      alternates: { languages: { th: `${siteUrl}/th`, en: `${siteUrl}/en` } },
    },
  ];

  for (const product of products) {
    entries.push(
      {
        url: `${siteUrl}/th/products/${product.slug}`,
        lastModified: now,
        changeFrequency: 'hourly',
        priority: 0.8,
        alternates: {
          languages: {
            th: `${siteUrl}/th/products/${product.slug}`,
            en: `${siteUrl}/en/products/${product.slug}`,
          },
        },
      },
      {
        url: `${siteUrl}/en/products/${product.slug}`,
        lastModified: now,
        changeFrequency: 'hourly',
        priority: 0.8,
        alternates: {
          languages: {
            th: `${siteUrl}/th/products/${product.slug}`,
            en: `${siteUrl}/en/products/${product.slug}`,
          },
        },
      }
    );
  }

  return entries;
}