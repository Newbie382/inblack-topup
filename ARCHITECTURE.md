# System Architecture — InBlack Top-Up Platform

เอกสารนี้อธิบายโครงสร้างระบบ กระบวนการทำงานตั้งแต่การสั่งซื้อจนถึงการเติมเกมและแจ้งสถานะแบบ Real-time รวมถึงแนวทางการรับมือความล้มเหลว (Failure Handling) ของระบบ InBlack Top-Up Platform

> **สถานะปัจจุบัน:** ส่วน Backend Stack (`proxy`, `api-1`, `api-2`, `worker`, `postgres`, `redis`, `mock-pay`, `mock-game`, `mailpit`) พัฒนาและทดสอบเสร็จแล้ว ส่วน `web` (Next.js App Router) อยู่ในเฟสถัดไป

---

## 1. ภาพรวมสถาปัตยกรรม (System Architecture Diagram)

```mermaid
flowchart TB
    Client[Customer / Admin Browser]
    Proxy[Nginx Reverse Proxy :80<br/>Round-Robin + SSE No-Buffering]

    subgraph AppTier[Application Tier]
        Web[web: Next.js App Router :3000<br/>Phase 2]
        Api1[api-1: Express TS :4000]
        Api2[api-2: Express TS :4000]
        Worker[worker: BullMQ Processor<br/>Fulfillment + Expiry + Stuck Recovery]
    end

    subgraph DataTier[Data & Messaging Tier]
        PG[(PostgreSQL 16<br/>Row Locks + Triggers + CHECK)]
        Redis[(Redis 7 AOF<br/>Pub/Sub + Queue + Rate Limit + Session + Cache)]
    end

    subgraph ExternalSim[Simulated External Services]
        MockPay[mock-pay :4001<br/>Checkout + Webhook Retry 8x]
        MockGame[mock-game :4002<br/>Non-Idempotent Top-Up API]
        Mailpit[mailpit :8025 / SMTP :1025<br/>OTP & Receipt Emails]
    end

    Client -->|HTTP / SSE| Proxy
    Proxy -->|/api/* /healthz /readyz /metrics| Api1
    Proxy -->|/api/* /healthz /readyz /metrics| Api2
    Proxy -->|/*| Web

    Api1 <--> PG
    Api2 <--> PG
    Api1 <--> Redis
    Api2 <--> Redis

    Worker <--> PG
    Worker <--> Redis

    Client -->|Pay on Mock Checkout| MockPay
    MockPay -->|POST /api/v1/webhooks/payment<br/>X-IBM-Signature| Proxy
    Api1 -.->|POST /refunds| MockPay
    Api2 -.->|POST /refunds| MockPay

    Worker -->|1. GET /topups/:ref<br/>2. POST /topups| MockGame
    Api1 -.->|OTP Email| Mailpit
    Api2 -.->|OTP Email| Mailpit
    Worker -.->|Receipt Email| Mailpit