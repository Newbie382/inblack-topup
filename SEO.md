# SEO, Accessibility & Performance — InBlack Top-Up Platform

เอกสารสรุปการออกแบบและตั้งค่าด้าน SEO, Internationalization (i18n), Accessibility และ Performance ของฝั่ง Frontend (`apps/web` — Next.js App Router) พร้อมเหตุผลการควบคุมการ Index ในแต่ละเส้นทาง โดยอ้างอิงตามโค้ดที่ใช้งานจริงในโปรเจกต์

---

## 1. สิ่งที่ทำจริงในโค้ด (`apps/web`)

### 1.1 Rendering Strategy (SSG / ISR) และ Multi-language (`hreflang`)
* **Root Redirect (`/`):** `src/app/page.tsx` ทำการ `redirect('/th')` เพื่อให้ผู้ใช้และ Search Engine เข้าสู่ URL ที่มีรหัสภาษาชัดเจน
* **Locale Segments (`/th`, `/en`):** `src/app/[locale]/layout.tsx` ประกาศ `generateStaticParams()` คืนค่า `[{ locale: 'th' }, { locale: 'en' }]`, ตรวจสอบความถูกต้องด้วย `isValidLocale()`, และครอบเนื้อหาด้วย `<div lang={locale}>` พร้อม `<footer>`
* **หน้าแรกและแคตตาล็อก (`/th`, `/en`):** `src/app/[locale]/page.tsx` ใช้ SSG/ISR (`export const revalidate = 15`)
* **หน้าสินค้า (`/[locale]/products/[slug]`):** `src/app/[locale]/products/[slug]/page.tsx` ใช้ SSG/ISR (`export const revalidate = 10` และ `export const dynamicParams = true`) พร้อม `generateStaticParams()` สำหรับสร้างหน้าสินค้าจาก API (มี fallback จาก `SEED_FALLBACK_PRODUCTS` ใน `src/lib/api.ts` กรณี Build Time ยังติดต่อ API ไม่ได้)
* **Canonical และ `hreflang`:** กำหนด `metadataBase` ใน `src/app/layout.tsx` (`process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost'`) และสร้าง `alternates.canonical` กับ `alternates.languages` (`th`, `en`, `x-default: '/th/...'`) ผ่าน `generateMetadata` ทั้งหน้าแคตตาล็อกและหน้าสินค้าทุกชิ้น
* **Head Metadata สำหรับทุก User-Agent (`htmlLimitedBots`):** กำหนด `htmlLimitedBots: /.*/` ใน `apps/web/next.config.ts` เพื่อปิด Streaming Metadata ลง `<body>` บนหน้า Dynamic SSR ที่อ่าน cookie ธีม ทำให้ `<title>`, `<meta name="description">`, `canonical`, `hreflang` และ `og:*` ถูกส่งออกใน `<head>` ครบถ้วนสำหรับทั้งเบราว์เซอร์, Lighthouse และ Search Crawler

### 1.2 Structured Data (JSON-LD), Dynamic OG Image และ Stock สด
* **JSON-LD (`Product` + `Offer`):** ฝัง `<script type="application/ld+json">` ใน `src/app/[locale]/products/[slug]/page.tsx` ระบุ `@type: "Product"`, `name`, `sku`, `description`, `image`, `brand` (`InBlackM`) และ `offers` (`@type: "Offer"`, `url`, `priceCurrency: "THB"`, `price` แปลงจากหน่วยสตางค์ด้วย `BigInt` ผ่าน `satangToDecimalString`, และ `availability` แยก `InStock` / `OutOfStock` ตามค่า `stock`)
* **XSS-Safe Serialization:** เข้ารหัสอักขระ `<`, `>`, `&` เป็น `\u003c`, `\u003e`, `\u0026` ในฟังก์ชัน `serializeJsonLd` เพื่อป้องกันการฉีดสคริปต์หากชื่อสินค้าถูกแก้เป็น XSS payload (เช่น `<img src=x onerror=alert(1)>`)
* **Dynamic OG Image:** `src/app/[locale]/products/[slug]/opengraph-image.tsx` ใช้ `ImageResponse` จาก `next/og` (`runtime = 'nodejs'`, ขนาด `1200×630`, `image/png`) แสดงชื่อแพ็กเกจ (สูงสุด 64 ตัวอักษร), SKU, ราคา (`THB`, แปลงด้วย `BigInt`) และป้ายสถานะสต็อก (`IN STOCK`, `FLASH SALE · N LEFT`, `OUT OF STOCK`) โดยดึงข้อมูลผ่าน `fetchServerProductBySlug(slug)` (`revalidate: 10`)
* **Live Flash Sale Stock:** `src/components/LiveProductStock.tsx` (Client Component) Polling ข้อมูลจาก `GET /api/v1/products/[slug]` (`cache: 'no-store'`) ทุก 5 วินาทีเมื่อแท็บเปิดอยู่ (`document.visibilityState !== 'hidden'`) และทำงานเฉพาะสินค้าที่จำกัดสต็อก (`initialStock !== null`) พร้อมประกาศเมื่อจำนวนสต็อกเปลี่ยนผ่าน `<span className="sr-only" role="status" aria-live="polite" aria-atomic="true">`

### 1.3 Crawling Control (`robots.txt`, `sitemap.xml` และ `noindex`)
* **`src/app/robots.ts` (`/robots.txt`):**
  * `Allow`: `/th`, `/en`, `/th/products/`, `/en/products/`
  * `Disallow`: `/admin`, `/th/tracking`, `/en/tracking`, `/th/my-orders`, `/en/my-orders`, `/th/checkout`, `/en/checkout`, `/api/`
  * ระบุ `sitemap: ${siteUrl}/sitemap.xml`
* **`src/app/sitemap.ts` (`/sitemap.xml`):**
  * ใช้ `export const revalidate = 60` ดึงสินค้าผ่าน `fetchServerProducts(60)`
  * ส่งออกเฉพาะ URL สาธารณะ (`/th`, `/en`, `/th/products/[slug]`, `/en/products/[slug]`) พร้อม `alternates.languages` (`th`, `en` — หมายเหตุ: ยังไม่ได้ใส่ `x-default` ใน sitemap)
  * **ไม่มี** หน้า `tracking`, `admin`, `my-orders` และ `checkout`
* **Meta Robots (`noindex, nofollow`):**
  * `src/app/[locale]/tracking/page.tsx`
  * `src/app/[locale]/my-orders/page.tsx`
  * `src/app/[locale]/checkout/page.tsx`
  * `src/app/admin/layout.tsx` (ครอบคลุมทุกหน้าภายใต้ `/admin/*`)
  * `src/app/[locale]/products/[slug]/page.tsx` (กรณีไม่พบสินค้า `!product`)

### 1.4 Accessibility (WCAG 2.2 AA), Typography, Theme และ Security Headers
* **Design Tokens & Theme:** ใช้ตัวแปรจาก `src/app/tokens.css` (Light: Red-White, Dark: Red-Black) สลับธีมด้วย Cookie `inblack_theme` ใน `src/components/Navbar.tsx` และอ่านฝั่ง Server ใน `src/app/layout.tsx` โดย**ไม่ใช้ inline `<script>`**
* **Self-Hosted Typography & Motion:** โหลดฟอนต์ **`Noto Sans Thai`**, **`Inter`** และ **`JetBrains Mono`** (น้ำหนัก `400`, `500`, `600`, `700`, `font-display: swap`) แบบ Self-hosted ผ่าน `@fontsource/noto-sans-thai`, `@fontsource/inter` และ `@fontsource/jetbrains-mono` ใน `src/app/layout.tsx` พร้อมกำหนด CSS variables (`--font-inter`, `--font-noto-thai`, `--font-jetbrains-mono`) ใน `src/app/globals.css` เพื่อไม่พึ่งโดเมนภายนอกตอน Build/Runtime และลดความเสี่ยงต่อ CSP; กำหนด `--line-height-thai: 1.5`, `--letter-spacing-thai: 0` ใน `tokens.css` / `globals.css`, และปิด animation/transition ภายใต้ `@media (prefers-reduced-motion: reduce)`
* **Keyboard & Screen Reader:** มี Skip-to-Content link (`href="#main-content"`), `:focus-visible` outline `2px` (`--focus-ring`), Tablist รองรับปุ่มลูกศร (`ArrowLeft`/`ArrowRight`) ใน `MyOrdersClient.tsx`, ฟอร์ม Checkout ผูก `aria-invalid` / `aria-describedby` บน `game-uid`, `checkout-email` และ `aria-describedby` บน `voucher-code`, หน้า Tracking ผูก `aria-invalid` / `aria-describedby` บน `track-order-id` พร้อมประกาศสถานะใหม่จาก SSE ผ่าน `role="status" aria-live="polite" aria-atomic="true"`
* **Responsive 320px:** กำหนด `overflow-x: clip`, `word-break: break-word` / `overflow-wrap: anywhere` และ Grid/Flexbox แบบยืดหยุ่นใน `globals.css`, `storefront.css` และ `admin.css`
* **Security Headers ใน `apps/web/next.config.ts`:** ปิด `poweredByHeader: false` และส่ง 4 Header ได้แก่ `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, และ `X-Frame-Options: SAMEORIGIN`

### 1.5 ข้อจำกัด / จุดที่ควรปรับปรุงเพิ่มเติมในโค้ดปัจจุบัน
* **`<html lang="th">` ใน `src/app/layout.tsx`:** Root Layout ปัจจุบันกำหนด `lang="th"`, ข้อความ Skip Link (`ข้ามไปยังเนื้อหาหลัก`), และ `metadata.description` เริ่มต้นเป็นภาษาไทยแบบตายตัว ส่วนหน้า `/en/*` กำหนดภาษาในชั้น `<div lang="en">` ภายใน `src/app/[locale]/layout.tsx` แทน
* **`Content-Security-Policy` (CSP):** ตั้งค่าควบคุมร่วมกับชั้น Reverse Proxy (`proxy`) โดยไม่ใช้ `unsafe-inline` สำหรับ `script-src` (ไม่ได้ประกาศใน `apps/web/next.config.ts` โดยตรง)
* **`x-default` ใน `sitemap.ts`:** มี `th` และ `en` ครบแล้ว แต่ยังไม่ได้เพิ่ม `x-default` ใน `alternates.languages` ของ sitemap (ต่างจาก `generateMetadata` ที่มีครบ)
* **`aria-describedby` ของ `track-email`:** ใน `OrderTrackingClient.tsx` ฟิลด์ `track-email` ยังใช้ Error ระดับฟอร์ม (`role="alert"`) ยังไม่ได้ผูกข้อความ Error รายฟิลด์เหมือน `track-order-id`

---

## 2. ทำไมหน้า `tracking`, `admin`, `my-orders` (และ `checkout`) ไม่ควรถูก Index

ระบบป้องกัน 2 ชั้นด้วย `<meta name="robots" content="noindex, nofollow">` ควบคู่กับการ `Disallow` ใน `robots.txt` และไม่ใส่ใน `sitemap.xml` ด้วยเหตุผลดังนี้:

1. **ป้องกันข้อมูลส่วนบุคคลและธุรกรรมรั่วไหล (PII & Transaction Privacy):**
   * หน้า **`tracking`** รับ `?order_id=ORD-...` จากขั้นตอนชำระเงิน หากถูก Index เลขออเดอร์จริงอาจไปปรากฏในผลการค้นหาสาธารณะ
   * หน้า **`my-orders`** และ **`admin`** แสดงข้อมูลอีเมล, Game UID, ประวัติการชำระเงิน, ยอดขาย และ Audit Logs ซึ่งเป็นข้อมูลเฉพาะเจ้าของออเดอร์หรือเจ้าหน้าที่ที่ผ่านการยืนยันตัวตน
2. **ลดความเสี่ยงการ Enumeration และสำรวจเส้นทางภายใน:**
   * แม้ระบบจะมีมาตรการป้องกันฝั่ง API (IDOR ตอบ `404`, `/orders/track` จำกัด 10 ครั้ง/นาที/IP และ 5 ครั้ง/นาที/order_id พร้อม `429 Retry-After`, OTP 6 หลักหมดอายุ 5 นาที ล็อก 15 นาทีหลังผิด 5 ครั้ง) แต่การไม่เปิดให้ Search Engine เก็บ URL เหล่านี้ช่วยลดพื้นผิวที่ผู้ไม่หวังดีจะค้นพบโครงสร้างระบบหรือเลขออเดอร์
3. **ไม่มีคุณค่าต่อการค้นหาสาธารณะ (No Search Intent / Login-Gated Content):**
   * ผู้ค้นหาต้องการหน้าแคตตาล็อกและราคาสินค้า ไม่ใช่หน้าฟอร์มเปล่า (`tracking`), หน้า Login OTP (`my-orders`), หน้า Login Admin (`admin`) หรือหน้าตะกร้าชั่วคราว (`checkout`)
4. **รักษา Crawl Budget:**
   * กัน Crawler ออกจากเส้นทาง Dynamic และ URL ที่มี Query Parameter แตกต่างกันจำนวนมาก เพื่อให้เน้นเก็บหน้าสาธารณะ (`/th`, `/en`, `/products/[slug]`) ที่เป็นหน้าทำ Conversion จริง

---

## 3. สถานะการตรวจสอบ Runtime และผล Lighthouse (Mobile)

* **Docker Compose (`docker compose ps`):** รันขึ้นครบทั้ง 10 Service (`web`, `api-1`, `api-2`, `proxy`, `worker`, `postgres`, `redis`, `mock-pay`, `mock-game`, `mailpit`) โดยทุกตัวอยู่ในสถานะ `Up` และ `postgres`, `redis`, `mailpit` ผ่านสถานะ `(healthy)`
* **E2E Guardrails (`tests/e2e/specs/full-flow.spec.ts`):** ตรวจสอบอัตโนมัติใน CI ทุกครั้งว่า `/robots.txt` บล็อก `/admin` และ `/th/tracking`, `/sitemap.xml` ไม่มี `tracking`/`admin`/`my-orders`, หน้า `/th/tracking` มี `noindex` และหน้า `/th/products/diamond-1000` มี JSON-LD `Product` ที่ถูกต้อง
* **Lighthouse (Mobile) — หน้าสินค้า (`/th/products/flash-skin-01`):** *(ทดสอบผ่าน Chrome Incognito → DevTools → Lighthouse → Mobile)*

| หมวดการประเมิน | เกณฑ์ขั้นต่ำ | คะแนนที่วัดได้ | หมายเหตุ |
| :--- | :---: | :---: | :--- |
| **Performance** | ≥ 90 | `100` | SSG/ISR + Self-hosted `@fontsource` (`display: swap`) |
| **Accessibility** | ≥ 95 | `100` | `tokens.css` Light/Dark, `:focus-visible`, `aria-describedby`, `aria-live` |
| **Best Practices** | ≥ 95 | `100` | Security headers จาก `proxy` + `next.config.ts` |
| **SEO** | 100 | `100` | `hreflang`, canonical, JSON-LD `Product`+`Offer`, `robots.txt`, `sitemap.xml` |