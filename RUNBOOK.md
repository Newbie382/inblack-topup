```markdown
# On-Call Operations Runbook — InBlack Top-Up Platform

คู่มือปฏิบัติการสำหรับทีม On-Call / Support / Finance เมื่อระบบเกิดเหตุผิดปกติใน Production หรือระหว่างการทดสอบความทนทาน

---

## 0. คำสั่งตรวจสอบสุขภาพระบบเบื้องต้น (Quick Triage)

```bash
# 1. เช็กสถานะทุก Container
docker compose ps

# 2. เช็ก Readiness (ต้องตอบ 200 {"status":"ready","checks":{"postgres":"ok","redis":"ok"}})
curl -i http://localhost/readyz

# 3. เช็ก Prometheus Metrics (Queue depth, DLQ, Order counts by status, Retries)
curl -s http://localhost/metrics | grep "^inblack_"

# 4. เช็ก Log ล่าสุดแบบ JSON (ไล่ตาม request_id ข้าม service ได้)
docker compose logs --tail=100 api-1 api-2 worker mock-pay mock-game