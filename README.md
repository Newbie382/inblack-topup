# InBlack Top-Up Platform

ระบบเติมเกม/ซื้อแพ็กเกจแบบครบวงจร ออกแบบภายใต้หลัก **"ไม่เสียเงินและไม่เสียของ"** โดยเก็บและคำนวณยอดเงินทั้งหมดเป็นจำนวนเต็มหน่วยสตางค์ (`BIGINT` / `BigInt`) ไม่มี `float/double` ในทุกชั้น

## สถาปัตยกรรมระบบ (Docker Compose)
* `proxy` (Nginx): Reverse proxy แบ่งโหลดแบบ Round-Robin ไปยัง `api-1` และ `api-2` พร้อมปิด buffering สำหรับ SSE
* `api-1`, `api-2` (Node.js + Express + TypeScript strict): REST API, Idempotency, Webhook Verification (HMAC-SHA256 over raw body), SSE Real-time ผ่าน Redis Pub/Sub
* `worker` (Node.js + BullMQ): ประมวลผล Fulfillment แยก process จาก API, Order Expiry Cron และ Stuck `IN_PROGRESS` Recovery
* `postgres` (PostgreSQL 16): ฐานข้อมูลหลักพร้อม `CHECK` constraints, Row-level Locking (`FOR UPDATE`) และ DB Trigger บังคับ State Machine
* `redis` (Redis 7): Pub/Sub ข้าม replica, Rate Limit, Session Store, Product Cache และ BullMQ Queue
* `mock-pay`: Payment gateway จำลองพร้อม 5 สถานการณ์ทดสอบและ Webhook retry 8 ครั้ง
* `mock-game`: ระบบเติมเกมปลายทางจำลอง (ไม่ทำ idempotency) ปรับความล้มเหลวผ่าน env
* `mailpit`: รับอีเมล OTP และใบเสร็จ (Web UI: `http://localhost:8025`)

## วิธีรันระบบ (สถานะปัจจุบัน: Backend Stack)
```bash
# รันฝั่ง Backend ครบทุก Service (พร้อม Seed Data อัตโนมัติ)
docker compose up -d --build postgres redis mailpit mock-game mock-pay api-1 api-2 worker proxy