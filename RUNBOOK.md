# On-Call Operations Runbook — InBlack Top-Up Platform

คู่มือปฏิบัติการสำหรับทีม On-Call / Support / Finance เมื่อเกิดเหตุขัดข้องในระบบ ครอบคลุม 3 สถานการณ์หลัก (DLQ ค้าง, Reconciliation ไม่ตรง, `mock-game` ล่มทั้งวัน) และการฟื้นตัวเมื่อ Container ล่ม

---

## 0. คำสั่งตรวจสอบสุขภาพระบบเบื้องต้น (Quick Triage)

```bash
# 1. เช็กสถานะทุก Container (ต้อง Up ครบทั้ง 10 Services)
docker compose ps

# 2. เช็ก Readiness (ต้องตอบ 200 {"status":"ready","checks":{"postgres":"ok","redis":"ok"}})
# หาก DB หรือ Redis ล่มต้องตอบ 503
curl -i http://localhost/readyz

# 3. เช็ก Prometheus Metrics (Order counts, Queue depth, DLQ, Retries)
curl -s http://localhost/metrics | grep "^inblack_"

# 4. เช็ก Log แบบ JSON ล่าสุด (ไล่ตาม request_id ข้าม api-1, api-2, worker, mock-pay, mock-game)
docker compose logs --tail=100 api-1 api-2 worker mock-pay mock-game
```

---

## 1. สถานการณ์ที่ 1: DLQ มีงานค้าง (`inblack_queue_dlq_failed > 0`) หรือออเดอร์ค้างใน `FAILED` / `IN_PROGRESS`

### อาการและสัญญาณเตือน
* ค่า `inblack_queue_dlq_failed` ใน `/metrics` มากกว่า `0` หรือ `inblack_orders_by_status{status="FAILED"}` เพิ่มขึ้น
* Admin Dashboard แสดงจำนวนงานใน Dead-Letter Queue (DLQ) ค้างอยู่
* ออเดอร์ค้างอยู่ในสถานะ `IN_PROGRESS` เกิน 2 นาที (บ่งชี้ว่า `worker` อาจตายหรือ Stuck Recovery ไม่ทำงาน)

### ขั้นตอนการตรวจวินิจฉัย
1. ตรวจสถานะ `worker` และ `mock-game`:
   ```bash
   docker compose ps worker mock-game
   docker compose logs --tail=120 worker
   ```
2. ตรวจสอบออเดอร์ที่มีสถานะ `FAILED` หรือ `IN_PROGRESS` พร้อมจำนวนครั้งที่พยายาม (`attempts`):
   ```bash
   docker compose exec -T postgres psql -U inblack -d inblack_db -c "
   SELECT o.id, o.status, o.updated_at, f.reference, f.status AS fulfill_status, f.attempts, f.last_attempt_at
   FROM orders o
   LEFT JOIN fulfillments f ON f.order_id = o.id
   WHERE o.status IN ('FAILED', 'IN_PROGRESS', 'NEEDS_REVIEW')
   ORDER BY o.updated_at DESC
   LIMIT 20;"
   ```
3. **กฎเหล็กก่อนสั่ง Retry ทุกครั้ง (กันเติมเกมซ้ำ — Invariant #2):** ตรวจสอบสถานะที่ `mock-game` ด้วย `reference` (`TOPUP-{order_id}`) ก่อนตัดสินใจเสมอ:
   ```bash
   curl -i http://localhost:4002/topups/TOPUP-<ORDER_ID>
   ```

### ขั้นตอนการแก้ไข
* **กรณี `worker` หยุดทำงาน:** สั่งรีสตาร์ต `docker compose up -d worker` ระบบ Stuck Recovery (`STUCK_POLL_MS=20000`, `STUCK_THRESHOLD_SECONDS=60`) จะดึงออเดอร์ที่ค้างใน `IN_PROGRESS` กลับเข้าคิวและตรวจสอบ `GET /topups/{reference}` ก่อนเติมให้อัตโนมัติภายใน < 2 นาที
* **กรณี `mock-game` กลับมาปกติแล้ว และออเดอร์อยู่ในสถานะ `FAILED` (ยังไม่เคยเติมสำเร็จ):**
  * ให้เจ้าหน้าที่สิทธิ์ **`support`** หรือ **`superadmin`** เข้าหน้า Admin Order Detail (`/admin/orders/{id}`) แล้วกด **Retry Fulfillment** (หรือยิง `POST /api/v1/admin/orders/{id}/retry-fulfillment` พร้อม Session Cookie และ `X-CSRF-Token`)
* **กรณีเติมไม่ได้ถาวร (เช่น Game UID ผิด หรือแพ็กเกจยกเลิก):**
  * ส่งต่อให้ทีม **`finance`** ดำเนินการคืนเงินเต็มจำนวนผ่าน Admin Refund Dialog ยืนยัน 2 ขั้น (`POST /api/v1/admin/orders/{id}/refund` พร้อม `Idempotency-Key` และเหตุผลที่ชัดเจน)

### การยืนยันหลังแก้ไข
* ตรวจว่าออเดอร์เปลี่ยนเป็น `COMPLETED` (หรือ `REFUNDED`), มีบันทึกใน `order_events` และ `audit_logs`
* ตรวจ `curl -s http://localhost:4002/stats` ยืนยันว่า `duplicate_count` เท่ากับ `0`

---

## 2. สถานการณ์ที่ 2: Reconciliation ไม่ตรง (Settlement CSV Discrepancies)

### อาการและสัญญาณเตือน
* ทีม `finance` อัปโหลดไฟล์ Settlement CSV (`event_id,order_id,type,amount_satang,settled_at`) ผ่านหน้า `/admin/reconciliation` (`POST /api/v1/admin/reconciliation`) แล้วระบบรายงานรายการที่ไม่ตรง (Discrepancies)

### แนวทางจัดการแยกตามประเภทความไม่ตรงกันทั้ง 4 แบบ

| ประเภทความไม่ตรงกัน | สาเหตุที่พบบ่อย | แนวทางตรวจสอบและแก้ไขของทีม Finance / On-Call |
| :--- | :--- | :--- |
| **1. มีที่ Provider แต่ไม่มีในระบบ** (`MISSING_IN_SYSTEM`) | Webhook ตกหล่น, signature หมดอายุ (> 300s), หรือ `proxy`/`api` ล่มจน `mock-pay` retry ครบ 8 ครั้งแล้วหยุด | 1. ตรวจ log ของ `mock-pay` และ `api-1`/`api-2` ด้วย `event_id` และ `order_id`<br/>2. ตรวจสถานะออเดอร์ใน `orders` และ `processed_webhooks`<br/>3. ถ้าลูกค้าจ่ายเงินจริงและยังไม่ได้รับของ ให้ยิง replay webhook ที่ลงนามถูกต้องหรือดำเนินการเติม/คืนเงินพร้อมบันทึกหลักฐานใน `audit_logs` |
| **2. มีในระบบแต่ไม่มีที่ Provider** (`MISSING_IN_PROVIDER`) | CSV ตัดรอบเวลา (cutoff) ยังไม่ครอบคลุมรายการล่าสุด หรือมี webhook จำลอง/ผิดพลาดในระบบ | 1. ตรวจ `occurred_at` และ `received_at` ใน `processed_webhooks` เทียบช่วงเวลาของไฟล์ CSV<br/>2. หากไม่พบที่ provider จริง ให้ย้ายออเดอร์เข้า `NEEDS_REVIEW` เพื่อระงับการเติมเกม/ตรวจสอบทุจริต |
| **3. ยอดเงินไม่ตรง** (`AMOUNT_MISMATCH`) | ลูกค้าจ่ายยอดไม่ตรงกับ `orders.total_satang` (เช่น เคสทดสอบ "จ่ายยอดไม่ตรง") | 1. ตรวจว่าออเดอร์อยู่ในสถานะ `NEEDS_REVIEW` และยังไม่ถูกเติมเกม<br/>2. เทียบ `processed_webhooks.amount_satang` กับ `orders.total_satang` (หน่วยสตางค์ล้วน)<br/>3. ตัดสินใจคืนเงินยอดที่รับเกิน/ผิดพลาดผ่าน `finance` role และบันทึกเหตุผลลง `order_events` + `audit_logs` |
| **4. สถานะไม่ตรง** (`STATUS_MISMATCH`) | `payment.succeeded` แต่ระบบยังเป็น `PENDING_PAYMENT`/`EXPIRED`, หรือ refund ที่ provider แล้วแต่สถานะในระบบยังไม่เป็น `REFUNDED` | 1. เปิด Timeline ในหน้า `/admin/orders/{id}` ตรวจ `order_events`, ประวัติ webhook และประวัติ fulfillment<br/>2. ตรวจว่าออเดอร์ถูก auto-refund เพราะสต็อกหมดหลัง `EXPIRED` หรือไม่ หากยังไม่ตรงให้ทีม `finance` ประสานงานปรับสถานะ/คืนเงินให้ยอดตรงกันทุกสตางค์ |

### คำสั่ง SQL ช่วยตรวจสอบข้อมูลอ้างอิง
```bash
docker compose exec -T postgres psql -U inblack -d inblack_db -c "
SELECT o.id, o.status, o.total_satang, o.refunded_satang,
       w.event_id, w.event_type, w.amount_satang AS webhook_amount, w.received_at
FROM orders o
LEFT JOIN processed_webhooks w ON w.order_id = o.id
WHERE o.id = '<ORDER_ID>'
ORDER BY w.received_at ASC;"
```

---

## 3. สถานการณ์ที่ 3: ระบบเติมเกมปลายทาง (`mock-game`) ล่มทั้งวัน (Extended Outage)

### อาการและสัญญาณเตือน
* `mock-game` ตอบ `5xx` ต่อเนื่อง (`FAIL_RATE=1.0`), ค้างจน timeout (`TIMEOUT_RATE=1.0`), หรือ Container ไม่ตอบสนอง
* Metrics แสดง `inblack_fulfillment_retries_total`, `inblack_queue_waiting` / `delayed` และ `inblack_queue_dlq_failed` พุ่งสูงขึ้นอย่างต่อเนื่อง ขณะที่ `inblack_orders_by_status{status="FAILED"}` เพิ่มขึ้น

### ขั้นตอนการรับมือระหว่างปลายทางล่ม (Containment)
1. **ยืนยันขอบเขตเหตุขัดข้อง:** ตรวจว่าความล้มเหลวเกิดเฉพาะปลายทาง `mock-game` ไม่ใช่ DB/Redis ของเรา:
   ```bash
   curl -i http://localhost/readyz
   curl -i http://localhost:4002/stats
   docker compose logs --tail=100 mock-game worker
   ```
2. **ห้ามคืนเงินอัตโนมัติแบบเหมาเข่ง และห้ามปิดระบบรับ Webhook:**
   * Webhook จาก `mock-pay` ยังคงต้องถูกบันทึกใน `processed_webhooks` และเปลี่ยนสถานะออเดอร์เป็น `PAID` เพื่อไม่ให้ข้อมูลการเงินหล่นหาย (รักษา Invariant #5)
   * งานที่เติมไม่สำเร็จจะถูก BullMQ Retry ตาม Exponential Backoff + Jitter และพักไว้ในสถานะ `FAILED` / DLQ อย่างปลอดภัย โดยไม่ทำให้ API หลักล่มตาม
3. **แจ้งสื่อสารและระงับการขายสินค้าเสี่ยงชั่วคราว (หากจำเป็น):**
   * ทีม `superadmin` สามารถปิดการเปิดขายสินค้า (`is_active = false`) ชั่วคราวผ่านหน้า `/admin/catalog` เพื่อชะลอคำสั่งซื้อใหม่จนกว่าปลายทางจะฟื้นตัว
   * ประกาศแจ้งลูกค้าว่าออเดอร์ที่ชำระเงินแล้วปลอดภัยและอยู่ในคิวรอการเติมเกม (ตรวจสอบสถานะสดได้ผ่านหน้า Tracking)

### ขั้นตอนการกู้คืนหลัง `mock-game` กลับมาใช้งานได้ (Recovery)
1. ยืนยันว่า `mock-game` ตอบกลับปกติและค่าจำลองความล้มเหลวถูกรีเซ็ตแล้ว (`FAIL_RATE=0.0`, `TIMEOUT_RATE=0.0`, `SUCCESS_BUT_TIMEOUT_RATE=0.0`)
2. ตรวจสอบและปล่อยให้ Stuck Recovery เคลียร์ออเดอร์ `IN_PROGRESS` ที่ค้างอยู่ (ต้องไม่มีออเดอร์ค้างใน `IN_PROGRESS` เกิน 2 นาทีหลังระบบกลับมาทำงาน)
3. ทยอยสั่ง **Retry Fulfillment** (`POST /api/v1/admin/orders/{id}/retry-fulfillment` ด้วยสิทธิ์ `support` ขึ้นไป) สำหรับออเดอร์ที่อยู่ในสถานะ `FAILED` ทีละชุด (Batch) เพื่อไม่ให้โหลดพุ่งใส่ปลายทางพร้อมกัน
   * *หมายเหตุ:* Worker จะเรียก `GET /topups/{reference}` ก่อนทุกครั้ง จึงปลอดภัยแม้บางออเดอร์เคยเข้าเคส `SUCCESS_BUT_TIMEOUT` ก่อนปลายทางล่ม
4. เปิดขายสินค้ากลับคืน (`is_active = true`) ใน `/admin/catalog`
5. ตรวจยืนยันหลังกู้คืน:
   * `curl -s http://localhost:4002/stats` → `duplicate_count` ต้องเป็น `0`
   * รัน Reconciliation CSV กับ `mock-pay` เมื่อปิดวันเพื่อให้ยอดเงินตรงทุกสตางค์

---

## 4. การรับมือเมื่อ Service ในระบบถูก `docker kill`

* **`api-1` หรือ `api-2` ตาย:** Nginx Round-Robin ส่ง request ไปยังอีก replica ทันที และ Docker restart ตัวที่ตายกลับมาอัตโนมัติ (ตรวจด้วย `docker compose ps` และ `curl http://localhost/readyz`)
* **`postgres` หรือ `redis` ตาย:** `/readyz` จะตอบ `503` ทันที หลังสั่ง `docker compose up -d postgres redis` ให้รอจนสถานะเป็น `(healthy)` และ `/readyz` กลับมาตอบ `200`, ข้อมูลไม่สูญหายเนื่องจากใช้ Named Volumes (`postgres_data`, `redis_data` พร้อม AOF)