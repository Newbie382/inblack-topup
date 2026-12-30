# ADR-0003: การส่งสถานะออเดอร์แบบ Real-time ข้าม API Replicas ด้วย SSE และ Redis Pub/Sub

* **สถานะ:** Accepted
* **วันที่:** 2026-12-29

## บริบท (Context)
API รันแบบ Scale-out 2 Replicas (`api-1`, `api-2`) หลัง Nginx Round-Robin และมี `worker` แยก Process ลูกค้าที่เปิดหน้า Tracking อาจเชื่อมต่อ Real-time ค้างอยู่ที่ `api-1` ขณะที่ Payment Webhook วิ่งเข้า `api-2` หรือ `worker` อัปเดตสถานะเป็น `IN_PROGRESS` / `COMPLETED` โดยระบบต้องแสดงสถานะใหม่ภายใน 2 วินาที และต้องไม่ตกหล่นหรือซ้ำเมื่อเน็ตหลุดแล้วต่อใหม่

## การตัดสินใจ (Decision)
1. **เลือก Server-Sent Events (SSE):** เปิด Endpoint `GET /api/v1/orders/:id/events` ส่ง `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no` และตั้งค่า Nginx `proxy_buffering off` พร้อมส่ง Heartbeat `: ping` ทุก 25 วินาที
2. **Cross-Replica Fan-out ด้วย Redis Pub/Sub:** ทุกครั้งที่ `api-1`, `api-2` หรือ `worker` Commit การเปลี่ยนสถานะลง `order_events` สำเร็จ จะ `PUBLISH` ไปที่ Channel `order_events:<order_id>` เพื่อให้ Replica ที่ถือ SSE Connection ส่งต่อให้ลูกค้าได้ทันที
3. **Zero-Gap / Zero-Duplicate Reconnect (`Last-Event-ID`):** เมื่อลูกค้าเชื่อมต่อใหม่พร้อม Header `Last-Event-ID`:
   * Subscribe Redis Channel และพัก Event สดไว้ใน Memory Buffer ก่อน
   * Query Event ที่ตกหล่นจาก PostgreSQL (`SELECT ... FROM order_events WHERE order_id = $1 AND id > $2 ORDER BY id ASC`) แล้วส่งออกตามลำดับ
   * ปล่อย Event จาก Buffer โดยกรองทิ้งทุกตัวที่ `ev.id <= lastSentId`
4. **ความปลอดภัย (Anti-IDOR):** อนุญาตเฉพาะ Admin, เจ้าของออเดอร์ที่ Login OTP แล้ว หรือ Guest ที่แนบ `stream_token` แบบลงนาม HMAC อายุสั้นจาก `POST /api/v1/orders/track` มิฉะนั้นตอบ `404`

## ทางเลือกที่พิจารณา (Alternatives Considered)
* **WebSockets:** เกินความจำเป็นเพราะการอัปเดตสถานะเป็นการสื่อสารทางเดียว (Server → Client) และไม่มีกลไก `Last-Event-ID` / Auto-reconnect ในตัวเบราว์เซอร์เหมือน `EventSource`
* **Sticky Sessions ที่ Nginx:** แก้ไม่ได้เพราะ Webhook จาก `mock-pay` ไม่มี Cookie ของลูกค้า และ Event การเติมเกมมาจาก `worker` ซึ่งเป็นคนละ Process อยู่ดี
* **Short Polling:** เพิ่มภาระให้ PostgreSQL และมีความหน่วงสูงกว่าเมื่อเทียบกับ Push

## ผลลัพธ์ที่ตามมา (Consequences)
* **ข้อดี:** API ทั้ง 2 Replicas ยังคง Stateless สมบูรณ์ อัปเดตสถานะถึงหน้าจอลูกค้าในระดับหลักสิบมิลลิวินาที (< 2 วินาที) และต่อเน็ตใหม่ได้ครบทุก Event โดยไม่ข้ามไม่ซ้ำ
* **ข้อเสีย / ข้อจำกัด:** Redis Pub/Sub ไม่เก็บข้อความย้อนหลังเอง แต่เราแก้จุดอ่อนนี้แล้วด้วยการใช้ PostgreSQL `order_events` เป็น Durable Event Log ควบคู่กับ Buffer ตอน Subscribe