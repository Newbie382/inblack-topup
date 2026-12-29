```markdown
# AI Usage Log (`AI_LOG.md`)

## 1. ส่วนที่ใช้ AI ช่วยพัฒนา
* วางโครงสร้างโปรเจกต์ Multi-service บน Docker Compose และ Nginx Reverse Proxy
* ร่าง SQL Schema, PostgreSQL Trigger สำหรับ State Machine และ Seed Data
* ร่างโค้ด Backend (`apps/api`, `apps/worker`, `apps/mock-pay`, `apps/mock-game`) และ OpenAPI 3.1 Spec
* ตรวจสอบ Edge Case ด้าน Concurrency, Idempotency และความปลอดภัยเทียบกับสเปกโจทย์

## 2. Prompt สำคัญที่ใช้
* สั่งให้วางโครงสร้างและสอนติดตั้งเครื่องมือทีละขั้นตอนโดยยึดกฎเหล็ก 4 ข้อ (ห้าม float กับเงิน, ห้าม oversell/double top-up/over-refund, `docker compose up --build` ผ่านในคำสั่งเดียว, ห้าม commit secret)
* สั่งให้ตรวจสอบโค้ดและไฟล์ `02_seed.sql` ซ้ำเทียบกับเอกสารทุกข้อเพื่อหาช่องโหว่ก่อนทดสอบจริง
* สั่งให้แก้ TypeScript strict errors กับ `@types/express` v5 และตรวจสอบพอร์ต Docker Compose

## 3. จุดที่ AI ตอบผิด / ตกหล่น และวิธีตรวจสอบจนจับได้

### กรณีที่ 1: คำนวณเงินด้วย `Math.floor(a / b)` บน JS `number` ซึ่งแอบแปลงเป็น Float ชั่วคราว
* **สิ่งที่ AI ทำพลาด:** โค้ด `pricing.ts` และ `seed-100k.ts` รอบแรกใช้ `Math.floor((net * 15 + 999) / 1000)` และ `Math.floor((total * 200 + 107) / 214)` บนชนิดข้อมูล `number` ซึ่งใน JavaScript การหาร `/` จะแปลงเป็น IEEE-754 float ก่อนปัดเศษ เสี่ยงผิดกฎห้ามใช้ float กับเงิน
* **วิธีจับได้และแก้ไข:** ตรวจสอบซ้ำตอนทบทวนกฎเหล็กและเปลี่ยนการคำนวณราคา/ค่าธรรมเนียม/VAT ทั้งหมดไปใช้ `BigInt` (`(net * 15n + 999n) / 1000n` และการคำนวณเศษ `% 107n`) ทั้งใน `pricing.ts`, `seed-100k.ts`, `mock-pay` และ `worker`

### กรณีที่ 2: ช่องโหว่ Business Rules และ Security ในโค้ด API และ Seed รอบแรก
* **สิ่งที่ AI ทำพลาด:**
  1. `02_seed.sql` รอบแรกเก็บรหัสผ่านแอดมินเป็น plaintext (`seed:Password123!`) แทนที่จะเป็น hash จริง
  2. `orders.ts` เช็กสิทธิ์ซื้อต่ออีเมล (`FLASH-SKIN-01`) โดยลืมตัดสถานะ `'FAILED'` ออกจากเงื่อนไข `NOT IN (...)`
  3. `webhooks.ts` ตอนรับ `payment.succeeded` หลัง `EXPIRED` เช็กเฉพาะ stock คงเหลือ แต่ลืมเช็กและจองโควต้าโค้ดส่วนลด (`vouchers.used_count`) กลับคืน
  4. `admin.ts` ใน route `/refund` ลืมตรวจว่าออเดอร์อยู่ในสถานะที่จ่ายเงินแล้วหรือยัง (เสี่ยงคืนเงินออเดอร์ `PENDING_PAYMENT`/`EXPIRED`)
* **วิธีจับได้และแก้ไข:** สั่งตรวจสอบโค้ดเทียบกับข้อ 4, 5.4 และ 6 ของโจทย์ทีละข้อ จากนั้นเปลี่ยน `02_seed.sql` ให้ใช้ `pgcrypto` (`crypt(..., gen_salt('bf', 10))`) คู่กับ `bcryptjs`, เพิ่ม `'FAILED'` ในเงื่อนไขเช็กสิทธิ์, เพิ่มการล็อกและตรวจ voucher ในเคส late payment และเพิ่ม whitelist สถานะที่ refund ได้

### กรณีที่ 3: ข้อผิดพลาดใน `docker-compose.yml` และ TypeScript `@types/express` v5
* **สิ่งที่ AI ทำพลาด:**
  1. `docker-compose.yml` รอบแรกมี Circular Dependency ระหว่าง `web` กับ `proxy` และตอนเพิ่มพอร์ต `5433:5432` เกิดพอร์ตชนกันและ YAML indentation ผิด ทำให้เชื่อมต่อ DBeaver ไม่ได้ (`Connection refused`)
  2. โค้ด `mock-game` และ `mock-pay` ใช้ `req.params.reference` / `req.params.orderId` เป็น `string` ตรง ๆ แต่ `@types/express` v5 กำหนด type เป็น `string | string[]` ทำให้ `tsc` compile ไม่ผ่าน (`TS2538`, `TS2345`)
* **วิธีจับได้และแก้ไข:** ตรวจสอบด้วย `docker compose config`, `docker compose ps`, ทดสอบเชื่อมต่อจริงผ่าน DBeaver และรัน `npm run build` จากนั้นแก้พอร์ต/indentation ใน `docker-compose.yml` และเพิ่ม helper `asString()` ในทุก service

## 4. ความแตกต่างระหว่าง Claude Design กับโค้ดจริง
*(จะอัปเดตเพิ่มเติมหลังสร้าง Frontend `apps/web` ตามไฟล์ใน `design/`)*