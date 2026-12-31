import { expect, test } from '@playwright/test';
import { or } from 'ajv';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost';
const FINANCE_EMAIL = process.env.E2E_FINANCE_EMAIL || 'finance@inblack.local';
const FINANCE_PASSWORD = process.env.E2E_FINANCE_PASSWORD || 'Password123!';

test.describe('InBlack Top-Up Platform — Core E2E & Guardrails', () => {
  test.beforeAll(async ({ request }) => {
    // เรียก _test/reset เฉพาะกรณีรันระบบด้วย APP_ENV=test (ถ้าไม่ใช่ test API จะตอบ 404 ซึ่งถือว่าปกติ)
    const resetResp = await request.post(`${BASE_URL}/api/v1/_test/reset`);
    expect([200, 204, 404]).toContain(resetResp.status());
  });

  test('SEO & Security guardrails: robots.txt, sitemap.xml, noindex, and client-side order checksum', async ({
    page,
    request,
  }) => {
    // 1) ตรวจ /robots.txt และ /sitemap.xml ต้องไม่มี tracking / admin / my-orders ใน sitemap
    const robotsResp = await request.get(`${BASE_URL}/robots.txt`);
    expect(robotsResp.status()).toBe(200);
    const robotsText = await robotsResp.text();
    expect(robotsText).toContain('/admin');
    expect(robotsText).toContain('/th/tracking');

    const sitemapResp = await request.get(`${BASE_URL}/sitemap.xml`);
    expect(sitemapResp.status()).toBe(200);
    const sitemapXml = await sitemapResp.text();
    expect(sitemapXml).toContain('/th');
    expect(sitemapXml).toContain('/en');
    expect(sitemapXml).not.toMatch(/\/(tracking|admin|my-orders)/);

    // 2) ตรวจหน้า Tracking มี noindex และปฏิเสธ checksum ผิด (ตัวอย่างข้อ 5.1) ก่อนยิง API
    let trackApiCalled = false;
    await page.route('**/api/v1/orders/track', async (route) => {
      trackApiCalled = true;
      await route.continue();
    });

    await page.goto('/th/tracking');
    const robotsMeta = page.locator('meta[name="robots"]');
    await expect(robotsMeta).toHaveAttribute('content', /noindex/i);

    await page.locator('#track-order-id').fill('ORD-2587965432159-458');
    await page.locator('#track-email').fill('e2e-invalid@example.com');
    await page.locator('form button[type="submit"]').click();

    await expect(page.locator('#track-order-id')).toHaveAttribute('aria-invalid', 'true');
    expect(trackApiCalled).toBe(false);
  });

  test('Full E2E flow: ซื้อ → จ่ายผ่าน mock-pay → เห็นสถานะเปลี่ยนแบบ real-time (SSE) → admin (finance) refund', async ({
    page,
  }) => {
    const customerEmail = `e2e-${Date.now()}@example.com`;

    // 1) เข้าหน้าสินค้าและตรวจ JSON-LD Product + Offer
    await page.goto('/th/products/diamond-1000');
    const jsonLdRaw = await page.locator('script[type="application/ld+json"]').first().textContent();
    expect(jsonLdRaw).toBeTruthy();
    const jsonLd = JSON.parse(jsonLdRaw || '{}') as Record<string, unknown>;
    expect(jsonLd['@type']).toBe('Product');
    expect(jsonLd.sku).toBe('DIAMOND-1000');

    // 2) ไปหน้า Checkout และสั่งซื้อแบบ Guest (ใช้ FLAT20)
    await page.goto('/th/checkout?sku=DIAMOND-1000');
    await page.locator('#game-uid').fill('PLAYER-E2E-001');
    await page.locator('#checkout-email').fill(customerEmail);
    await page.locator('#voucher-code').fill('FLAT20');

    // ดักจับ POST /api/v1/orders เพื่ออ่าน Body ให้เสร็จก่อนเบราว์เซอร์สั่ง window.location.assign เปลี่ยนหน้า
    let resolveOrder!: (val: {
      status: number;
      data: { id?: string; payment_url?: string };
    }) => void;
    const createdOrderPromise = new Promise<{
      status: number;
      data: { id?: string; payment_url?: string };
    }>((resolve) => {
      resolveOrder = resolve;
    });

    await page.route('**/api/v1/orders', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const bodyText = await response.text();
      let data: { id?: string; payment_url?: string } = {};
      try {
        data = JSON.parse(bodyText) as { id?: string; payment_url?: string };
      } catch {
        // เก็บ object ว่างไว้ให้ assertion ด้านล่างรายงาน status ที่ผิดพลาดแทน
      }
      resolveOrder({ status: response.status(), data });
      await route.fulfill({ response, body: bodyText });
    });

    await page.locator('form button[type="submit"]').click();

    const { status: createOrderStatus, data: createdOrder } = await createdOrderPromise;
    await page.unroute('**/api/v1/orders');

    expect(createOrderStatus).toBeLessThan(300);
    expect(createdOrder.id).toMatch(/^ORD-\d{13}-\d{3}$/);
    const orderId = createdOrder.id!;

    // 3) หน้า mock-pay กดปุ่ม "จ่ายสำเร็จ"
    if (createdOrder.payment_url) {
      await page.waitForURL((url) => url.href.includes('4001') || url.pathname.includes('pay'), {
        timeout: 15_000,
      });
      const paySuccessBtn = page
        .getByRole('button', { name: /^(จ่ายสำเร็จ|Pay Success|Pay Succeeded|Succeed)$/i })
        .or(page.getByRole('button', { name: /จ่ายสำเร็จ(?!.*5|.*60|.*ช้า|.*ไม่ตรง)/i }))
        .first();
      await expect(paySuccessBtn).toBeVisible();
      await paySuccessBtn.click();
    }

    // 4) เปิดหน้า Tracking และตรวจ Real-time SSE จนสถานะเป็น COMPLETED / เสร็จสิ้น
    await page.goto(`/th/tracking?order_id=${encodeURIComponent(orderId)}`);
    await page.locator('#track-order-id').fill(orderId);
    await page.locator('#track-email').fill(customerEmail);
    await page.locator('form button[type="submit"]').click();

    await expect(page.getByText(/เสร็จสิ้น|COMPLETED/i).first()).toBeVisible({
      timeout: 30_000,
    });

    // 5) Login หลังบ้านด้วย Role finance แล้วเข้าหน้ารายละเอียดออเดอร์เพื่อทำ Refund ยืนยัน 2 ขั้น
    await page.goto('/admin/login');
    await page.locator('input[type="email"]').fill(FINANCE_EMAIL);
    await page.locator('input[type="password"]').fill(FINANCE_PASSWORD);

    const loginRespPromise = page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url().includes('login')
    );
    await page.locator('form button[type="submit"]').click();

    const loginResp = await loginRespPromise;
    expect(
      loginResp.status(),
      `Admin login failed (${loginResp.status()}) for ${FINANCE_EMAIL} — ตรวจสอบ E2E_FINANCE_EMAIL / E2E_FINANCE_PASSWORD ให้ตรงกับ seed ใน README.md`
    ).toBeLessThan(300);

    // รอให้ออกจาก /admin/login จริง ๆ (ห้าม match /admin/login) และบันทึก profile ลง sessionStorage แล้ว
    await page.waitForURL(
      (url) =>
        url.pathname === '/admin' ||
        (url.pathname.startsWith('/admin/') && !url.pathname.startsWith('/admin/login'))
    );
    await expect
      .poll(() => page.evaluate(() => window.sessionStorage.getItem('inblack_admin_profile')))
      .not.toBeNull();

    await page.goto(`/admin/orders/${encodeURIComponent(orderId)}`);
    await expect(page).toHaveURL(new RegExp(`/admin/orders/${orderId}`));
    await expect(page.getByText(orderId).first()).toBeVisible();

    // ขั้นที่ 1: เปิด Dialog คืนเงิน
    const openRefundBtn = page
      .getByRole('button', { name: /คืนเงิน|Refund/i })
      .first();
    await expect(openRefundBtn).toBeVisible();
    await openRefundBtn.click();

    // กรอกเหตุผลการคืนเงิน (ถ้ามีช่อง reason ใน Dialog)
    const dialog = page.getByRole('dialog');
    if (await dialog.isVisible()) {
      const reasonInput = dialog.locator('input[type="text"], textarea').last();
      if (await reasonInput.isVisible()) {
        const currentVal = await reasonInput.inputValue();
        if (!currentVal) {
          await reasonInput.fill('E2E full refund verification');
        }
      }

      // ขั้นที่ 2: ยืนยันการคืนเงิน
      const confirmStep1 = dialog.getByRole('button', { name: /ดำเนินการต่อ|ถัดไป|Continue|Next|ยืนยัน/i }).first();
      await confirmStep1.click();

      const finalConfirm = dialog.getByRole('button', { name: /ยืนยันคืนเงิน|Confirm Refund|ยืนยัน/i }).last();
      if (await finalConfirm.isVisible()) {
        await finalConfirm.click();
      }
    }

    // ตรวจว่าสถานะอัปเดตเป็น REFUNDED
    await expect(page.getByText(/คืนเงินแล้ว|REFUNDED/i).first()).toBeVisible({
      timeout: 20_000,
    });
  });
});