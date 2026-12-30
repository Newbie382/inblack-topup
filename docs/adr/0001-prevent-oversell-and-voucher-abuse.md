# ADR-0001: การป้องกันการขายเกินสต็อก (Oversell) และการใช้โค้ดส่วนลดเกินสิทธิ์ภายใต้ Concurrency สูง

* **สถานะ:** Accepted
* **วันที่:** 2026-12-29

## บริบท (Context)
สินค้า Flash Sale (`FLASH-SKIN-01`) มีสต็อกจำกัดเพียง 100 ชิ้นและจำกัดการซื้อ 2 ชิ้นต่ออีเมล ส่วนโค้ดส่วนลด `SAVE10` ใช้ได้รวม 10 ครั้งทั้งระบบและ 1 ครั้งต่ออีเมล ในสถานการณ์จริงอาจมีลูกค้ากดสั่งซื้อพร้อมกันหลายพันคำขอผ่าน API ทั้ง 2 Replicas (`api-1`, `api-2`) การขายเกินสต็อกหรือให้ใช้โค้ดเกินสิทธิ์แม้แต่ 1 ครั้งถือเป็นความผิดพลาดร้ายแรง

## การตัดสินใจ (Decision)
ใช้ **PostgreSQL Pessimistic Locking ร่วมกับ DB Constraints** ภายใน Transaction เดียวกันของ `POST /api/v1/orders`:
1. **Lock ลำดับที่ 1 (`Idempotency-Key`):** เรียก `pg_advisory_xact_lock(hashtext('idem:' || key))` เพื่อกันคำขอซ้ำพร้อมกัน
2. **Lock ลำดับที่ 2 (`email`):** เรียก `pg_advisory_xact_lock(hashtext('email:' || email))` เพื่อป้องกันลูกค้าอีเมลเดียวกันยิงหลาย Request พร้อมกันเพื่อข้ามเพดาน `max_per_email` ของสินค้าและโค้ดส่วนลด
3. **Lock ลำดับที่ 3 (`products`):** ล็อกแถวสินค้าด้วย `SELECT ... FROM products WHERE sku = ANY($1) AND is_active = TRUE ORDER BY sku ASC FOR UPDATE` (บังคับเรียงตาม `sku` เพื่อป้องกัน Deadlock เมื่อสั่งหลายสินค้าพร้อมกัน และใช้ลำดับเดียวกันใน Worker Expiry Cron)
4. **Lock ลำดับที่ 4 (`vouchers`):** ล็อกแถวโค้ดส่วนลดด้วย `SELECT ... FROM vouchers WHERE code = $1 AND is_active = TRUE FOR UPDATE` แล้วค่อยอัปเดต `used_count = used_count + 1`
5. **ชั้นป้องกันระดับฐานข้อมูล (Defense-in-Depth):** กำหนด `CHECK (stock IS NULL OR stock >= 0)` และ `CHECK (max_total_uses IS NULL OR used_count <= max_total_uses)` บน Schema โดยตรง

## ทางเลือกที่พิจารณา (Alternatives Considered)
* **Optimistic Locking (Version Column):** ลดเวลาล็อกในกรณีปกติ แต่เมื่อเกิด Flash Sale ที่มีคนแย่ง SKU เดียวกันพร้อมกันหลักพัน จะเกิด Retry Storm และอัตรา Request ล้มเหลวสูง
* **ตัดสต็อกผ่าน Redis Atomic `DECR` อย่างเดียว:** เร็วกว่า แต่เสี่ยงเกิด State Drift ระหว่าง Redis กับ PostgreSQL หากเกิด Crash ระหว่างสร้างออเดอร์หรือคืนสต็อกเมื่อหมดอายุ

## ผลลัพธ์ที่ตามมา (Consequences)
* **ข้อดี:** รับประกัน Invariant 100% (ไม่มีทาง Oversell และใช้โค้ดเกินสิทธิ์) โดยไม่เกิด Deadlock และไม่ต้องเขียนกลไก Reconcile ระหว่าง Redis กับ Postgres
* **ข้อเสีย / ข้อจำกัด:** คำขอที่ซื้อ SKU เดียวกันหรือใช้อีเมลเดียวกันจะถูกประมวลผลแบบเรียงคิวในระดับ Transaction (ระยะเวลาสั้นระดับไม่กี่มิลลิวินาที) ซึ่งยอมรับได้เพื่อแลกกับความถูกต้องสมบูรณ์ของข้อมูลการเงิน