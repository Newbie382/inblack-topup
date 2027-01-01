# ADR-0002: Idempotency ของ Payment Webhook และระบบเติมเกมปลายทาง (Fulfillment)

* **สถานะ:** Accepted
* **วันที่:** 2026-12-29

## บริบท (Context)
1. Payment Provider (`mock-pay`) อาจส่ง Webhook `event_id` เดิมซ้ำพร้อมกันหลายตัว (เช่น 5 ครั้งพร้อมกัน), Retry สูงสุด 8 ครั้ง หรือส่งลำดับสลับกัน (`payment.failed` มาหลัง `payment.succeeded`)
2. ระบบเติมเกมปลายทาง (`mock-game`) **ไม่ทำ Idempotency ให้** หากยิง `POST /topups` ซ้ำด้วย `reference` เดิมจะเติมเกมให้ลูกค้าซ้ำทันที และยังมีโอกาสเกิด `SUCCESS_BUT_TIMEOUT` (เติมสำเร็จแล้วแต่ค้างจน Client Timeout) หรือ Worker ถูก `docker kill` กลางทาง

## การตัดสินใจ (Decision)

### ฝั่ง Payment Webhook (`POST /api/v1/webhooks/payment`)
1. ตรวจลายเซ็น `X-IBM-Signature` (`HMAC-SHA256`) บน **Raw Body Buffer** ก่อน Parse JSON และตรวจ Timestamp ห่างจากเวลาปัจจุบันไม่เกิน 300 วินาที
2. ใช้ตาราง `processed_webhooks (event_id PRIMARY KEY)` ด้วยคำสั่ง `INSERT ... ON CONFLICT (event_id) DO NOTHING RETURNING event_id` ภายใน Transaction เดียวกับการเปลี่ยนสถานะออเดอร์ หาก `rowCount === 0` ให้ตอบ `200 OK` ทันทีโดยไม่ทำซ้ำ
3. จัดการลำดับสลับ: หาก `payment.failed` มาถึงเมื่อสถานะไม่ใช่ `PENDING_PAYMENT` ให้เพิกเฉยไม่ย้อนสถานะ และหาก `payment.succeeded` มาหลัง `PAYMENT_FAILED` ให้เข้า `NEEDS_REVIEW`
4. ตรวจสอบความตรงกันของยอดเงิน (`amount_satang`): หาก `payment.succeeded` ส่ง `amount_satang` ไม่ตรงกับ `orders.total_satang` (หน่วยสตางค์) ให้เปลี่ยนสถานะออเดอร์เป็น `NEEDS_REVIEW` ทันที หยุดการส่งงานเข้าคิว Fulfillment เพื่อไม่ให้เติมเกมผิดยอด และบันทึกประวัติลง `processed_webhooks` กับ `order_events` เพื่อให้ทีม Finance ตรวจสอบผ่านหน้า Reconciliation

### ฝั่ง Fulfillment Worker (`apps/worker`)
1. **Deterministic Reference:** สร้างรหัสอ้างอิงตายตัวต่อออเดอร์/รายการ (`TOPUP-<order_id>` หรือ `TOPUP-<order_id>-<sku>`)
2. **Distributed Lock:** ใช้ Redis `SET lock:fulfill:<order_id> <token> NX PX 30000` (และปล่อย Lock ด้วย Lua Script) เพื่อกัน Worker หรือ Recovery Sweep ยิงซ้อนกัน
3. **Check-Before-Act Pattern:** ทุกครั้งก่อนยิง `POST /topups` Worker **ต้องเรียก `GET /topups/{reference}` ก่อนเสมอ** (Timeout 8 วินาที):
   * หากได้ `200 OK` → แปลว่าปลายทางเติมสำเร็จไปแล้ว (เช่น เคส `SUCCESS_BUT_TIMEOUT` หรือ Crash ก่อน Commit) ให้ข้าม `POST /topups` แล้วปิดสถานะเป็น `COMPLETED` ทันที
   * หากได้ `404 Not Found` → จึงยิง `POST /topups`
4. **Retry, DLQ และ Stuck Recovery:** ตั้ง Retry สูงสุด 6 ครั้งด้วย Exponential Backoff + Jitter หากพังถาวรให้เก็บงานใน BullMQ Failed Set (DLQ) และเปลี่ยนออเดอร์เป็น `FAILED` พร้อมรัน Stuck `IN_PROGRESS` Recovery Sweep ทุก 20 วินาที (กู้คืนเมื่อค้างเกิน 60 วินาที เพื่อไม่ให้ค้างเกิน 2 นาทีตามข้อกำหนด)

## ทางเลือกที่พิจารณา (Alternatives Considered)
* **พึ่ง BullMQ `jobId` Deduplication อย่างเดียว:** ป้องกันแค่การ Enqueue ซ้ำ แต่ไม่สามารถป้องกันการเติมซ้ำเมื่อ Job เดิมถูก Retry หลังเจอ `SUCCESS_BUT_TIMEOUT`
* **ไม่เช็ก `GET` ก่อน แต่จับ Error จาก `POST`:** ใช้ไม่ได้เพราะ `mock-game` ไม่ปฏิเสธ `reference` ซ้ำ

## ผลลัพธ์ที่ตามมา (Consequences)
* **ข้อดี:** รับประกันว่า 1 ออเดอร์จะเติมเกมสำเร็จไม่เกิน 1 ครั้ง (`duplicate_count = 0`) แม้เจอ Timeout หลอก, Webhook ซ้ำพร้อมกัน หรือ `docker kill`
* **ข้อเสีย / ข้อจำกัด:** เพิ่มคำขอ `GET /topups/{reference}` 1 ครั้งก่อนการเติมทุกครั้ง ซึ่งแลกกับความปลอดภัยระดับ 100% จากการเสียของซ้ำ