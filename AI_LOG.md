# AI Usage Log (`AI_LOG.md`)

## 1. ส่วนที่ใช้ AI ช่วยพัฒนา
* วางโครงสร้างโปรเจกต์ Multi-service บน Docker Compose (10 Services) และ Nginx Reverse Proxy
* ร่าง SQL Schema (`infra/db/01_schema.sql`), PostgreSQL Triggers สำหรับ State Machine และ Append-only `order_events`, และ Seed Data
* ร่างโค้ด Backend (`apps/api`, `apps/worker`, `apps/mock-pay`, `apps/mock-game`) และ OpenAPI 3.1 Specification (`openapi.yaml`)
* ร่างโค้ด Frontend (`apps/web` — Next.js 15 App Router) ให้สอดคล้องกับ Design System และหน้าจอที่ออกแบบด้วย Claude Design ในโฟลเดอร์ `design/`
* ออกแบบชุดทดสอบครบทั้ง 5 ชั้น (`tests/` และ `tests/e2e/`), `Makefile` และ GitHub Actions CI Pipeline 6 ขั้นตอน (`.github/workflows/ci.yml`)
* ตรวจสอบ Edge Cases ด้าน Concurrency, Idempotency, Security, SEO และจัดทำเอกสาร (`README.md`, `ARCHITECTURE.md`, `RUNBOOK.md`, `SEO.md`, `docs/adr/`)

---

## 2. Prompt สำคัญที่ใช้
* สั่งให้วางโครงสร้างและพัฒนาทีละส่วนโดยยึดกฎเหล็ก 4 ข้อ (ห้าม float กับเงิน, ห้าม oversell/double top-up/over-refund, `docker compose up --build` ผ่านในคำสั่งเดียวบนเครื่องสะอาด, ห้าม commit secret จริง)
* สั่งให้ตรวจสอบโค้ดและไฟล์ `02_seed.sql` ซ้ำเทียบกับเอกสารโจทย์ทุกข้อเพื่อหาช่องโหว่ก่อนทดสอบจริง
* สั่งให้วิเคราะห์ Error Log จริงจาก GitHub Actions ทีละขั้น (`integration`, `concurrency`, `e2e`, `build-image`) โดยอ้างอิงเฉพาะโค้ดจริงในโปรเจกต์และสเปก PDF เพื่อไม่ให้เดาข้ามไฟล์
* สั่งให้แก้ปัญหาความปลอดภัยและ UX เฉพาะจุด เช่น การปิด Browser Autofill บน `/admin/login` และพิจารณาความเสี่ยงก่อนตัดสินใจไม่เพิ่มฟอร์มแก้ไขโค้ดส่วนลดที่ใช้งานอยู่

---

## 3. จุดที่ AI ตอบผิด / ตกหล่น และวิธีตรวจสอบจนจับได้

### กรณีที่ 1: คำนวณเงินด้วย `Math.floor(a / b)` บน JS `number` ซึ่งแอบแปลงเป็น Float ชั่วคราว
* **สิ่งที่ AI ทำพลาด:** โค้ด `pricing.ts` และ `seed-100k.ts` รอบแรกใช้ `Math.floor((net * 15 + 999) / 1000)` และ `Math.floor((total * 200 + 107) / 214)` บนชนิดข้อมูล `number` ซึ่งใน JavaScript การหาร `/` จะแปลงเป็น IEEE-754 float ก่อนปัดเศษ เสี่ยงผิดกฎห้ามใช้ float กับเงิน
* **วิธีจับได้และแก้ไข:** ตรวจสอบซ้ำตอนทบทวนกฎเหล็กและเปลี่ยนการคำนวณราคา/ค่าธรรมเนียม/VAT ทั้งหมดไปใช้ `BigInt` (`(net * 15n + 999n) / 1000n` และการคำนวณเศษ `% 107n`) ทั้งใน `pricing.ts`, `seed-100k.ts`, `mock-pay`, `worker` และ `apps/web/src/lib/money.ts`

### กรณีที่ 2: ช่องโหว่ Business Rules และ Security ในโค้ด API และ Seed รอบแรก
* **สิ่งที่ AI ทำพลาด:**
  1. `02_seed.sql` รอบแรกเก็บรหัสผ่านแอดมินเป็น plaintext (`seed:Password123!`) แทนที่จะเป็น hash จริง
  2. `orders.ts` เช็กสิทธิ์ซื้อต่ออีเมล (`FLASH-SKIN-01`) โดยลืมตัดสถานะ `'FAILED'` ออกจากเงื่อนไข `NOT IN (...)`
  3. `webhooks.ts` ตอนรับ `payment.succeeded` หลัง `EXPIRED` เช็กเฉพาะ stock คงเหลือ แต่ลืมเช็กและจองโควต้าโค้ดส่วนลด (`vouchers.used_count`) กลับคืน
  4. `admin.ts` ใน route `/refund` ลืมตรวจว่าออเดอร์อยู่ในสถานะที่จ่ายเงินแล้วหรือยัง (เสี่ยงคืนเงินออเดอร์ `PENDING_PAYMENT`/`EXPIRED`)
* **วิธีจับได้และแก้ไข:** ไล่ตรวจสอบโค้ดเทียบกับข้อ 4, 5.4 และ 6 ของโจทย์ทีละข้อ จากนั้นเปลี่ยน `02_seed.sql` และ `seed.ts` ให้ใช้ `pgcrypto` (`crypt(..., gen_salt('bf', 10))`), เพิ่ม `'FAILED'` ในเงื่อนไขเช็กสิทธิ์, เพิ่มการล็อกและตรวจ voucher ในเคส late payment และเพิ่ม whitelist สถานะที่ refund ได้

### กรณีที่ 3: ข้อผิดพลาดใน `docker-compose.yaml` และ TypeScript `@types/express` v5
* **สิ่งที่ AI ทำพลาด:**
  1. `docker-compose.yaml` รอบแรกมี Circular Dependency ระหว่าง `web` กับ `proxy` และตอนเพิ่มพอร์ต `5433:5432` เกิดพอร์ตชนกันและ YAML indentation ผิด ทำให้เชื่อมต่อฐานข้อมูลจาก Host ไม่ได้
  2. โค้ด `mock-game` และ `mock-pay` ใช้ `req.params.reference` / `req.params.orderId` เป็น `string` ตรง ๆ แต่ `@types/express` v5 กำหนด type เป็น `string | string[]` ทำให้ `tsc` compile ไม่ผ่าน (`TS2538`, `TS2345`)
* **วิธีจับได้และแก้ไข:** ตรวจสอบด้วย `docker compose config`, `docker compose ps`, ทดสอบเชื่อมต่อจริง และรัน `npm run build` จากนั้นแก้พอร์ต/indentation ใน `docker-compose.yaml` และเพิ่ม helper `asString()` ในทุก service

### กรณีที่ 4: ข้อผิดพลาดบน GitHub Actions CI (`ci.yml`), อีเมล E2E และ Deadlock ตอน `/_test/reset`
* **สิ่งที่ AI ทำพลาด / ตกหล่น:**
  1. `ci.yml` เวอร์ชันแรกรันเทสต์โดยเช็ก `apps/api/package.json` แทนที่จะเรียกจาก `tests/` ผ่าน `Makefile` และตอนแก้ `APP_ENV=test` เกิดการวางคำสั่งผิดไปอยู่ใน Job 6 (`build-image`) แทน Job 4 (`integration`) และ Job 5 (`e2e`)
  2. ใน `tests/e2e/specs/full-flow.spec.ts` ใช้ค่า fallback อีเมลเป็น `finance@inblack.local` (ตกตัว `m`) ไม่ตรงกับ seed จริง `finance@inblackm.local` ทำให้ Login หลังบ้านได้ `401` และมี unused `import { or } from 'ajv';` ติดเข้ามา
  3. ใน `apps/api/src/lib/seed.ts` คำสั่ง `TRUNCATE TABLE` เรียงล็อกตารางลูก `order_events` ก่อนตารางแม่ `orders` ทำให้เกิด Lock-Order Inversion Deadlock (`40P01`) กับ `worker` / คำขอค้างระหว่างรันชุด Concurrency Test และตอบ `500`
* **วิธีจับได้และแก้ไข:** ตรวจสอบจาก GitHub Actions Error Logs จริงในแต่ละ Job จากนั้นแก้ `ci.yml` ให้ส่ง `APP_ENV=test` เฉพาะ Job 4–5 พร้อม step ยืนยัน `APP_ENV=test` ในทุก service, แก้โดเมนอีเมลและลบ import ส่วนเกินใน `full-flow.spec.ts`, และจัดลำดับตารางแม่ก่อนลูก (`orders`, `products`, `vouchers` → ตารางลูก) พร้อม `SET LOCAL lock_timeout = '2000ms'` และ retry เฉพาะ PG transient error (`40P01`, `55P03`, `40001`) ใน `POST /api/v1/_test/reset`

### กรณีที่ 5: `next/font/google` ทำให้ Docker Build ฝั่ง `web` ล้มเหลวแบบไม่แน่นอนบน CI
* **สิ่งที่ AI ทำพลาด:** ใช้ `next/font/google` โหลด `Noto_Sans_Thai`, `Inter` และ `JetBrains_Mono` ใน `apps/web/src/app/layout.tsx` ซึ่งต้องเชื่อมต่อ Google Fonts ระหว่าง `next build` และเกิด `TypeError: Cannot read properties of null (reading '1')` ใน `@next/font/dist/google/loader.js` ระหว่าง Job 4 และ Job 6 บน GitHub Actions
* **วิธีจับได้และแก้ไข:** อ่าน stack trace จาก Docker Build Log และเปลี่ยนฟอนต์ทั้ง 3 ตัวมาเป็น Self-hosted ผ่าน `@fontsource/noto-sans-thai`, `@fontsource/inter`, `@fontsource/jetbrains-mono` พร้อมกำหนด CSS variables ใน `apps/web/src/app/globals.css` ทำให้ `docker compose build --no-cache web` ผ่านแบบ Deterministic โดยไม่ต้องพึ่งเครือข่ายภายนอก

---

## 4. ความแตกต่างระหว่าง Claude Design กับโค้ดจริง

ไฟล์ออกแบบจาก Claude Design ถูก Export เป็น Standalone HTML และ PDF ไว้ครบในโฟลเดอร์ `design/`:
* `design/inblack-design.html` / `design/inblack-design.pdf` (Design System & Tokens)
* `design/inblack-customer.html` / `design/inblack-customer.pdf` (Customer Storefront, Checkout, Tracking, My Orders)
* `design/inblack-admin.html` / `design/inblack-admin.pdf` (Admin Portal)

จุดที่โค้ดจริง (`apps/web`) ปรับแตกต่างจากไฟล์ออกแบบและเหตุผล:
1. **การโหลดฟอนต์ (`@fontsource` แทน Google Fonts CDN):** คงฟอนต์ `Noto Sans Thai`, `Inter`, `JetBrains Mono` และ Design Tokens (`tokens.css` / `globals.css`) ตรงตาม Design แต่เปลี่ยนวิธีการโหลดเป็น Self-hosted ผ่าน `@fontsource/*` เพื่อให้ `docker compose up --build` ทำงานได้เสถียรและไม่ติดข้อจำกัด CSP
2. **การสลับ Light / Dark Mode ด้วย Cookie ฝั่ง Server:** อ่านค่า `inblack_theme` จาก Cookie ใน Server Component (`src/app/layout.tsx`) แทนการใช้ inline `<script>` เพื่อรองรับนโยบาย CSP ที่ห้าม `unsafe-inline` สำหรับสคริปต์
3. **ปิด Browser Autofill บน `/admin/login`:** ตั้ง `autoComplete="off"` และ `autoComplete="new-password"` เพื่อไม่ให้ Password Manager ของเบราว์เซอร์เติมบัญชีเก่าค้างไว้ในหน้าเข้าสู่ระบบหลังบ้านระหว่างสลับทดสอบหลาย Role
4. **ขอบเขตหน้า Admin Catalog (`/admin/catalog`):** เปิดให้แก้ไขสินค้า (`name`, `price_satang`, `stock`, `is_active`) และสร้างโค้ดส่วนลดใหม่ (`POST /api/v1/admin/vouchers`) แต่ไม่เพิ่มฟอร์มแก้ไข/ลบโค้ดส่วนลดเดิม เพื่อป้องกันผลกระทบต่อข้อจำกัด `used_count <= max_total_uses` และความถูกต้องของประวัติการตรวจสอบย้อนหลัง