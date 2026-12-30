# ADR-0005: การรับประกันความถูกต้องทางการเงินระดับฐานข้อมูล (Zero-Float Satang, Byte-Exact Idempotency และ DB-Enforced Invariants)

* **สถานะ:** Accepted
* **วันที่:** 2026-12-29

## บริบท (Context)
จุดที่ซับซ้อนและเกิดบั๊กเงียบได้ง่ายที่สุดในระบบการเงินไม่ใช่แค่การคำนวณสูตรราคาให้ถูกในเคสปกติ แต่คือการรับประกันว่า **ไม่มีชั้นใดของระบบแอบทำให้เงินคลาดเคลื่อน 1 สตางค์, เปลี่ยนลำดับไบต์ของ Response ซ้ำ, คืนเงินเกินยอด หรือแอบแก้ประวัติสถานะออเดอร์ได้** แม้โค้ดฝั่ง Application ในอนาคตจะมีบั๊กหรือมีหลาย Request ยิงเข้ามาพร้อมกัน

## การตัดสินใจ (Decision)
1. **Zero-Float Arithmetic ด้วย `BigInt` และ `BIGINT` ทุกชั้น:**
   * เก็บเงินทุกคอลัมน์ใน PostgreSQL เป็น `BIGINT` หน่วยสตางค์และ Snapshot ราคาสินค้าลง `order_items.unit_price_satang` ทันทีที่สร้างออเดอร์ (แก้ราคาสินค้าทีหลังไม่กระทบออเดอร์เดิม)
   * คำนวณส่วนลด, ค่าธรรมเนียมปัดขึ้น (TrueMoney `1.5%`, Card `2.9% + ฿3.00`) และ VAT 7% แบบ `round_half_up` ด้วย `BigInt` 100% — หลีกเลี่ยงแม้กระทั่ง `Math.floor(a / b)` บน JS `number` เพราะตัวดำเนินการ `/` แปลงค่าเป็น IEEE-754 Float ชั่วคราวก่อนปัดเศษ
2. **เก็บ `idempotency_keys.response_body` เป็น `TEXT` แทน `JSONB`:**
   * PostgreSQL `JSONB` จะ Parse แล้วจัดเรียงลำดับ Key ใหม่และตัด Whitespace ซึ่งทำให้การส่งซ้ำด้วย `Idempotency-Key` เดิมคืนผลไม่เหมือนเดิมทุกไบต์ การเก็บเป็น Raw JSON `TEXT` คู่กับ `pg_advisory_xact_lock` รับประกันว่ารอบที่ 1 ถึง 20 ได้ Status + Body เหมือนกันทุกไบต์ (เก็บไว้ 24 ชม. และตอบ `422 IDEMPOTENCY_KEY_REUSED` หาก Payload ต่าง)
3. **บังคับ State Machine และ Append-Only Audit ที่ระดับ Database Trigger:**
   * Trigger `trg_enforce_order_state_transition` (`BEFORE UPDATE OF status ON orders`) ปฏิเสธการข้ามสถานะที่ผิดแผนภาพด้วยรหัส `23514`
   * Trigger `trg_order_events_append_only` (`BEFORE UPDATE OR DELETE ON order_events`) ปฏิเสธการแก้ไขหรือลบประวัติ Event ทุกกรณี (`APPEND_ONLY_VIOLATION`)
4. **ป้องกันการคืนเงินเกินยอดแบบ Concurrent:**
   * `POST /api/v1/admin/orders/:id/refund` ล็อกแถวออเดอร์ด้วย `FOR UPDATE`, บังคับ `Idempotency-Key`, ตรวจ Whitelist สถานะที่จ่ายเงินแล้ว, มี DB Constraint `CHECK (refunded_satang <= total_satang)` และแจ้ง `POST /refunds` ไปยัง `mock-pay` เพื่อให้ Reconciliation ตรงกันทุกสตางค์

## ทางเลือกที่พิจารณา (Alternatives Considered)
* **ตรวจ State Machine และความถูกต้องเฉพาะใน TypeScript Service Layer:** เสี่ยงถูกข้ามได้จากสคริปต์ Migration, Admin Endpoint ใหม่ หรือ Bug ใน Worker
* **เก็บ `idempotency_keys.response_body` เป็น `JSONB`:** Query ข้างในได้ง่ายกว่า แต่ไม่สามารถรับประกัน Byte-for-Byte Equality ตามสเปกข้อ 8.2 ได้

## ผลลัพธ์ที่ตามมา (Consequences)
* **ข้อดี:** ข้อกำหนดทางการเงินหลักทั้งหมดถูกบังคับใช้เป็น Hard Guarantee ที่ระดับ Database และ Type System ไม่ขึ้นกับวินัยของโค้ดฝั่ง UI หรือ Route ใด Route หนึ่ง
* **ข้อเสีย / ข้อจำกัด:** การรีเซ็ตข้อมูลในโหมดทดสอบ (`/_test/reset`) ต้องใช้ `TRUNCATE ... CASCADE` (ไม่ใช้ `DELETE`) เพื่อไม่ให้ชน Trigger Append-only และต้องแปลง `BigInt` กลับเป็น Integer JSON ที่ขอบเขต API อย่างระมัดระวัง