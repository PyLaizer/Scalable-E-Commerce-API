import {
  buildOrderCancelledEmail,
  buildOrderCreatedEmail,
  buildOrderShippedEmail,
  buildPaymentFailedEmail,
  buildPaymentSucceededEmail,
  buildWelcomeEmail,
  escapeHtml,
  formatCurrency,
} from './email-templates';

describe('email-templates', () => {
  describe('helpers', () => {
    it('escapes HTML special characters', () => {
      expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
        '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
      );
    });

    it('formats currency amounts from cents', () => {
      expect(formatCurrency(12999, 'USD')).toBe('$129.99');
      expect(formatCurrency(500, 'EUR')).toContain('5.00');
    });
  });

  describe('buildWelcomeEmail', () => {
    it('renders welcome email and escapes HTML in user input', () => {
      const result = buildWelcomeEmail({
        userId: 'user-1',
        email: 'alice@example.com',
        firstName: '<script>Alice</script>',
        lastName: 'Smith',
        registeredAt: '2026-12-14T10:00:00.000Z',
      });

      expect(result.subject).toContain('Welcome');
      expect(result.html).toContain('&lt;script&gt;Alice&lt;/script&gt;');
      expect(result.html).not.toContain('<script>Alice</script>');
      expect(result.text).toContain('alice@example.com');
    });
  });

  describe('buildOrderCreatedEmail', () => {
    it('renders order items, formatted total, and escapes HTML', () => {
      const result = buildOrderCreatedEmail('Bob', {
        orderId: 'ord-123',
        userId: 'user-2',
        items: [
          {
            productId: 'prod-1',
            sku: 'SKU-001',
            name: '<b>Mechanical Keyboard</b>',
            unitPriceCents: 8999,
            quantity: 2,
          },
        ],
        totalAmountCents: 17998,
        currency: 'USD',
        shippingAddress: '123 Main St <script>alert(1)</script>',
      });

      expect(result.subject).toContain('#ord-123');
      expect(result.html).toContain('$179.98');
      expect(result.html).toContain('&lt;b&gt;Mechanical Keyboard&lt;/b&gt;');
      expect(result.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(result.html).not.toContain('<script>alert(1)</script>');
      expect(result.text).toContain('$179.98');
      expect(result.text).toContain('SKU-001');
    });
  });

  describe('buildPaymentSucceededEmail', () => {
    it('renders payment receipt with formatted amount and provider reference', () => {
      const result = buildPaymentSucceededEmail('Carol', {
        paymentId: 'pay-456',
        orderId: 'ord-456',
        userId: 'user-3',
        amountCents: 4550,
        currency: 'USD',
        providerReference: 'pi_3abc<script>',
        paidAt: '2026-12-14T10:05:00.000Z',
      });

      expect(result.subject).toContain('#ord-456');
      expect(result.html).toContain('$45.50');
      expect(result.html).toContain('pi_3abc&lt;script&gt;');
      expect(result.html).not.toContain('<script>');
      expect(result.text).toContain('$45.50');
      expect(result.text).toContain('pay-456');
    });
  });

  describe('buildPaymentFailedEmail', () => {
    it('renders payment failure notice with reason and escaped HTML', () => {
      const result = buildPaymentFailedEmail('Dave', {
        paymentId: 'pay-789',
        orderId: 'ord-789',
        userId: 'user-4',
        amountCents: 9900,
        currency: 'USD',
        reason: 'Insufficient funds <img src=x onerror=alert(1)>',
        failedAt: '2026-12-14T10:10:00.000Z',
      });

      expect(result.subject).toContain('Payment Failed');
      expect(result.subject).toContain('#ord-789');
      expect(result.html).toContain('$99.00');
      expect(result.html).toContain(
        '&lt;img src=x onerror=alert(1)&gt;',
      );
      expect(result.html).not.toContain('<img src=x');
      expect(result.text).toContain('$99.00');
    });
  });

  describe('buildOrderShippedEmail', () => {
    it('renders carrier and tracking number with HTML escaping', () => {
      const result = buildOrderShippedEmail('Eve', {
        orderId: 'ord-999',
        userId: 'user-5',
        carrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
        shippedAt: '2026-12-14T11:00:00.000Z',
      });

      expect(result.subject).toContain('#ord-999');
      expect(result.subject).toContain('Shipped');
      expect(result.html).toContain('UPS');
      expect(result.html).toContain('1Z999AA10123456784');
      expect(result.text).toContain('1Z999AA10123456784');
    });
  });

  describe('buildOrderCancelledEmail', () => {
    it('renders cancellation reason and escapes HTML', () => {
      const result = buildOrderCancelledEmail('Frank', {
        orderId: 'ord-000',
        userId: 'user-6',
        reason: 'Stock unavailable <script>evil()</script>',
      });

      expect(result.subject).toContain('Cancelled');
      expect(result.subject).toContain('#ord-000');
      expect(result.html).toContain('&lt;script&gt;evil()&lt;/script&gt;');
      expect(result.html).not.toContain('<script>evil()</script>');
      expect(result.text).toContain('Stock unavailable');
    });
  });
});
