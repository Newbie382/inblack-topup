# InBlack Top-Up Platform

ระบบเติมเกมและซื้อแพ็กเกจแบบครบวงจร พัฒนาภายใต้หลัก **"ไม่เสียเงินและไม่เสียของ"** — เก็บและคำนวณยอดเงินทั้งหมดเป็นจำนวนเต็มหน่วยสตางค์ (`BIGINT` / `BigInt`) โดยไม่มี `float/double` ในทุกชั้น (Database, API, Worker, Mock Services และ Frontend)

---

## สถาปัตยกรรมระบบ (10 Services บน Docker Compose)

| Service | เทคโนโลยี | หน้าที่หลัก | พอร์ต (Host) |
| :--- | :--- | :--- | :--- |
| `proxy` | Nginx (`nginx:alpine`) | Reverse Proxy แบ่งโหลดแบบ Round-Robin ไปยัง `api-1`, `api-2`, เส้นทางเว็บไป `web` และปิด buffering สำหรับ SSE | `80` |
| `web` | Next.js 15 (App Router, TS `strict: true`) | หน้าลูกค้า (`/th`, `/en`, สินค้า, Checkout, Tracking, My Orders) และ Admin Portal (`/admin/*`) | ผ่าน `proxy` (`:80`) |
| `api-1`, `api-2` | Node.js 22 + Express + TypeScript (`strict: true`) | REST API 2 Replica: Pricing, Idempotency, Webhook HMAC-SHA256 over raw body, Auth/RBAC/CSRF, SSE Real-time | ผ่าน `proxy` (`:80`) |
| `worker` | Node.js 22 + BullMQ | ประมวลผล Fulfillment แยก process จาก API, Order Expiry Polling (`EXPIRY_POLL_MS`) และ Stuck `IN_PROGRESS` Recovery (`STUCK_POLL_MS`) | Internal |
| `postgres` | PostgreSQL 16 (`postgres:16-alpine`) | ฐานข้อมูลหลักพร้อม `CHECK` constraints, Row-level Locking (`FOR UPDATE`), DB Triggers บังคับ State Machine และ Append-only `order_events` | `5433` → `5432` |
| `redis` | Redis 7 (`redis:7-alpine`, AOF) | Pub/Sub ข้าม replica, Rate Limit, Session Store, Cache และ BullMQ Queue | Internal |
| `mock-pay` | Node.js + Express + TypeScript | Payment Gateway จำลองพร้อมหน้า Checkout 5 สถานการณ์ และ Webhook Retry Exponential Backoff สูงสุด 8 ครั้ง | `4001` |
| `mock-game` | Node.js + Express + TypeScript | ระบบเติมเกมปลายทางจำลอง (Non-idempotent) ปรับ `FAIL_RATE`, `TIMEOUT_RATE`, `SUCCESS_BUT_TIMEOUT_RATE`, `LATENCY_MS` ผ่าน env | `4002` |
| `mailpit` | Mailpit (`axllent/mailpit`) | รับอีเมล OTP และใบเสร็จ (SMTP `:1025` / Web UI `:8025`) | `8025`, `1025` |

---

## วิธีรันระบบ (คำสั่งเดียวพร้อม Seed Data)

ข้อกำหนดเบื้องต้น: Docker Engine / Docker Desktop พร้อม Docker Compose v2 (และ Node.js 22 + `make` สำหรับรันชุดทดสอบจากเครื่อง Host)

```bash
# 1. คัดลอกไฟล์ตัวแปรสภาพแวดล้อมตัวอย่าง (ไม่ commit secret จริงลง repo)
cp .env.example .env

# 2. รันระบบครบทั้ง 10 Service พร้อมสร้าง Schema และ Seed Data อัตโนมัติ
docker compose up --build
# หรือรันเบื้องหลังผ่าน Makefile:
make up
```

**URLs สำหรับใช้งานหลังระบบพร้อม (`GET http://localhost/readyz` ตอบ `200 OK`):**
* **หน้าร้าน (TH / EN):** `http://localhost/th` และ `http://localhost/en`
* **Admin Portal:** `http://localhost/admin/login`
* **Mailpit Web UI (ดู OTP / ใบเสร็จ):** `http://localhost:8025`
* **Mock Payment Gateway:** `http://localhost:4001`
* **Mock Game API (`/stats`):** `http://localhost:4002/stats`
* **Health / Readiness / Prometheus Metrics:** `http://localhost/healthz`, `http://localhost/readyz`, `http://localhost/metrics`

---

## Seed Data และ Credential ทดสอบ

ฐานข้อมูลถูก Seed อัตโนมัติจาก `infra/db/01_schema.sql` + `infra/db/02_seed.sql` (และรีเซ็ตด้วยค่าเดียวกันผ่าน `apps/api/src/lib/seed.ts` เมื่อรันในโหมด `APP_ENV=test`)

### บัญชี Admin (RBAC 4 ระดับ)

| Role | Email | Password | สิทธิ์การใช้งาน |
| :--- | :--- | :--- | :--- |
| `viewer` | `viewer@inblackm.local` | `Password123!` | ดูตารางออเดอร์ (PII ถูก mask), ดู Dashboard |
| `support` | `support@inblackm.local` | `Password123!` | + ดู PII เต็ม (อีเมล/Game UID ไม่ mask), สั่ง Retry Fulfillment |
| `finance` | `finance@inblackm.local` | `Password123!` | + ทำ Refund (เต็มจำนวน/บางส่วน), ดูและรัน Reconciliation CSV |
| `superadmin` | `superadmin@inblackm.local` | `Password123!` | + จัดการสินค้า (แก้ไขชื่อ/ราคา/สต็อก/เปิด-ปิดขาย) และสร้างโค้ดส่วนลดใหม่ |

### สินค้าและโค้ดส่วนลดเริ่มต้น
* **สินค้า:** `DIAMOND-1000` (฿349.00, ไม่จำกัด), `DIAMOND-5000` (฿1,590.00, ไม่จำกัด), `MONTHLY-PASS` (฿179.00, จำกัด 1 ชิ้น/ออเดอร์), `FLASH-SKIN-01` (฿99.00, สต็อก 100 ชิ้น, จำกัด 2 ชิ้น/อีเมล)
* **โค้ดส่วนลด:** `SAVE10` (ลด 10% สูงสุด ฿50, ขั้นต่ำ ฿200, รวม 10 ครั้งทั้งระบบ, 1 ครั้ง/อีเมล), `FLAT20` (ลด ฿20, ขั้นต่ำ ฿100, ไม่จำกัดจำนวน)
* **Webhook Secret ทดสอบ:** `whsec_test_inblackm_2026` (กำหนดผ่าน `PAYMENT_WEBHOOK_SECRET`)

---

## การทดสอบ (Test Pyramid & CI/CD)

โปรเจกต์มี `Makefile` สำหรับรันตรวจสอบครบทุกชั้นในคำสั่งเดียว (`make test`) และ GitHub Actions Pipeline 6 ขั้นตอน (`1. Lint` → `2. Typecheck` → `3. Unit` → `4. Integration, Concurrency & Contract` → `5. Playwright E2E` → `6. Build Docker Images`) ใน `.github/workflows/ci.yml`

> **หมายเหตุสำคัญเรื่อง `APP_ENV=test`:** เพื่อความปลอดภัยตามข้อกำหนด Endpoint `POST /api/v1/_test/reset` จะถูกปิดและตอบ `404` เมื่อรันด้วยค่าเริ่มต้น (`APP_ENV=development`) ก่อนรันชุด `integration`, `concurrency`, `contract` หรือ `e2e` ให้เปิด stack ด้วย `APP_ENV=test` ชั่วคราว

```bash
# เปิด Stack ในโหมดทดสอบเพื่อให้ /api/v1/_test/reset ทำงานได้
# (Linux/macOS)
APP_ENV=test docker compose up --build -d
# (Windows Command Prompt)
# set APP_ENV=test && docker compose up --build -d

# รันทุกชั้นในคำสั่งเดียว (lint -> typecheck -> unit -> integration -> concurrency -> contract -> e2e)
make test
```

คำสั่งแยกแต่ละชั้นใน `Makefile`:
* `make lint` — รัน ESLint ฝั่ง `apps/web`
* `make typecheck` — รัน `next typegen && tsc --noEmit` (`apps/web`) และ `tsc --noEmit` (`apps/api`)
* `make test-unit` — ทดสอบการคำนวณราคาสตางค์ทั้ง 3 เคสตัวอย่าง + edge cases, State Machine transitions และ Order Checksum (`mod 997`)
* `make test-integration` — ทดสอบ DB State Machine, Append-only `order_events`, Idempotency, Webhook Signature/Edge Cases, Rate Limit (`429 Retry-After`), SSE `Last-Event-ID` และ Reconciliation บน PostgreSQL + Redis จริง
* `make test-concurrency` — พิสูจน์ Invariants ข้อ 5.4 (#1–#4) ด้วย concurrent requests จริง (`FLASH-SKIN-01` 150 concurrent ≤ 100, duplicate webhooks 5x = 1 top-up, concurrent refunds 5x = 1 สำเร็จ, `SAVE10` 1/email และ 10 global, Idempotency 20x byte-exact)
* `make test-contract` — ตรวจสอบ API Response เทียบกับ `openapi.yaml` (OpenAPI 3.1)
* `make test-e2e` — ทดสอบ Playwright ครบ Flow (SEO/Security guardrails + ซื้อ → `mock-pay` → SSE `COMPLETED` → `finance` login & refund 2 ขั้น)

---

## เอกสารและไฟล์ Design ในรีโป

* **Claude Design Exports (`design/`):**
  * `design/inblack-design.html` และ `design/inblack-design.pdf` (Design System & Tokens)
  * `design/inblack-customer.html` และ `design/inblack-customer.pdf` (Customer Flow)
  * `design/inblack-admin.html` และ `design/inblack-admin.pdf` (Admin Portal)
* **เอกสารสถาปัตยกรรมและปฏิบัติการ:**
  * `ARCHITECTURE.md` — แผนภาพสถาปัตยกรรม, Sequence Diagram และการจัดการ Failure
  * `docs/adr/` — Architecture Decision Records 5 เรื่อง (`0001`–`0005`)
  * `openapi.yaml` — OpenAPI 3.1 Specification
  * `RUNBOOK.md` — คู่มือ On-Call (DLQ ค้าง, Reconciliation ไม่ตรง, `mock-game` ล่มทั้งวัน)
  * `SEO.md` — การตั้งค่า SEO, i18n, Accessibility และเหตุผลการทำ `noindex`
  * `AI_LOG.md` — บันทึกการใช้ AI, กรณีที่ AI ผิดพลาดและการแก้ไข, ความต่างระหว่าง Design กับโค้ดจริง

---

## ขอบเขตที่ทำเสร็จ / ยังไม่เสร็จ (อย่างตรงไปตรงมา)

### สิ่งที่ทำเสร็จและตรวจสอบแล้ว
* สถาปัตยกรรมครบทั้ง 10 Service รันด้วย `docker compose up --build` พร้อม 2 API Replicas หลัง Nginx Round-Robin
* กฎการเงินหน่วยสตางค์จำนวนเต็มล้วน (`BIGINT`/`BigInt`), Order ID สุ่ม 13 หลัก + Checksum `mod 997`, Price Snapshot และ DB-level State Machine + Append-only `order_events`
* Invariants ข้อ 5.4 ครบทั้ง 5 ข้อ พร้อมชุด Concurrency Test พิสูจน์จริงบน PostgreSQL + Redis
* `mock-pay` (5 ปุ่มจำลอง + HMAC-SHA256 + retry 8x) และ `mock-game` (Non-idempotent + failure env controls + `/stats`)
* Security: IDOR `404`, `/orders/track` Anti-enumeration + Rate Limit (`429 Retry-After`), OTP ทาง Mailpit, `httpOnly` Session Cookie + CSRF (`timingSafeEqual`), XSS-safe rendering, PII Masking สำหรับ `viewer`
* Real-time SSE ข้าม Replica (`api-1` ↔ `api-2`) พร้อม `Last-Event-ID` replay และ Admin Dashboard/Reconciliation CSV/Cursor Pagination (พร้อม index และสคริปต์ seed 100,000 แถวใน `apps/api/scripts/seed-100k.ts`)
* Frontend Next.js 15 (TH/EN, SSG/ISR, JSON-LD, Dynamic OG Image, Self-hosted `@fontsource` fonts, Light/Dark mode, WCAG 2.2 AA, `robots.txt`, `sitemap.xml`, `noindex`)
* ครบชุด Test Pyramid (Unit, Integration, Concurrency, Contract, E2E) และ GitHub Actions CI 6 ขั้นตอน

* **รายละเอียด SEO/a11y ระดับย่อย (บันทึกไว้ใน `SEO.md` ข้อ 1.5):** Root `<html lang="th">` ใช้ `<div lang={locale}>` แยกภาษาในระดับ layout ย่อย, `sitemap.ts` มี `th`/`en` แต่ยังไม่ได้เพิ่ม `x-default` และฟิลด์ `track-email` ใช้ error ระดับฟอร์ม
* **หน้าแก้ไขโค้ดส่วนลดเดิมใน Admin Catalog:** รองรับการแก้ไขสินค้า (`name`, `price_satang`, `stock`, `is_active`) และการ **สร้างโค้ดส่วนลดใหม่** (`POST /api/v1/admin/vouchers`) แต่จงใจไม่เปิดฟอร์มแก้ไข/ลบโค้ดส่วนลดที่ใช้งานอยู่ เพื่อป้องกันการชน DB Constraint (`used_count <= max_total_uses`) และรักษาความถูกต้องของการตรวจสอบย้อนหลัง (หากต้องการเปลี่ยนเงื่อนไขให้สร้างโค้ดใหม่แทน)
* **หน้าจัดการผู้ใช้ Admin (CRUD UI):** ทำการ Seed บัญชีครบทั้ง 4 Role และบังคับ RBAC ครบทุก Endpoint แล้ว แต่ยังไม่ได้สร้างหน้า UI สำหรับเพิ่ม/แก้ไขบัญชี Admin ผ่านเว็บ
* **รายละเอียด SEO/a11y ระดับย่อย (บันทึกไว้ใน `SEO.md` ข้อ 1.5):** Root `<html lang="th">` ใช้ `<div lang={locale}>` แยกภาษาในระดับ layout ย่อย, `sitemap.ts` มี `th`/`en` แต่ยังไม่ได้เพิ่ม `x-default`, ฟิลด์ `track-email` ใช้ error ระดับฟอร์ม และผลคะแนน Lighthouse Mobile รอบสุดท้ายรอการบันทึกผลวัดจริง
* **ฟีเจอร์โบนัสที่ไม่ได้ทำ:** Mobile App (Flutter/SwiftUI/Jetpack Compose), OpenTelemetry + Jaeger (ใช้ JSON structured logs ที่มี `request_id` + Prometheus `/metrics` แทน) และ Live Demo Deployment