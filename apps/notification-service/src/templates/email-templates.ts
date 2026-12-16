import type {
  OrderCreatedPayload,
  OrderShippedPayload,
  PaymentFailedPayload,
  PaymentSucceededPayload,
  UserEmailVerificationRequestedPayload,
  UserRegisteredPayload,
} from '@ecommerce/contracts';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface OrderCancelledEmailPayload {
  orderId: string;
  userId: string;
  reason: string;
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

export function formatCurrency(amountCents: number, currency: string): string {
  const normalizedCurrency = (currency || 'USD').trim().toUpperCase();
  const amount = amountCents / 100;

  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalizedCurrency,
    }).format(amount);
  } catch {
    return `${normalizedCurrency} ${amount.toFixed(2)}`;
  }
}

function wrapHtmlLayout(title: string, bodyHtml: string): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `<title>${escapeHtml(title)}</title>`,
    '</head>',
    '<body style="margin:0;padding:0;background-color:#f5f7fa;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">',
    '<tr>',
    '<td align="center">',
    '<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;border:1px solid #e5e7eb;overflow:hidden;">',
    '<tr>',
    '<td style="background-color:#111827;color:#ffffff;padding:20px 24px;font-size:18px;font-weight:600;">Scalable E-Commerce</td>',
    '</tr>',
    `<tr><td style="padding:24px;font-size:15px;line-height:1.6;">${bodyHtml}</td></tr>`,
    '<tr>',
    '<td style="padding:16px 24px;background-color:#f9fafb;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">',
    'This is an automated notification from Scalable E-Commerce. Please do not reply directly to this email.',
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

export function buildWelcomeEmail(payload: UserRegisteredPayload): RenderedEmail {
  const safeFirstName = escapeHtml(payload.firstName);
  const safeEmail = escapeHtml(payload.email);
  const subject = `Welcome to Scalable E-Commerce, ${payload.firstName}!`;

  const bodyHtml = [
    `<h1 style="margin:0 0 12px;font-size:22px;color:#111827;">Welcome, ${safeFirstName}!</h1>`,
    '<p style="margin:0 0 12px;">Your account has been created and is ready to use.</p>',
    `<p style="margin:0 0 12px;"><strong>Registered email:</strong> ${safeEmail}</p>`,
    '<p style="margin:0;">Happy shopping!</p>',
  ].join('');

  const text = [
    `Welcome, ${payload.firstName}!`,
    '',
    'Your account has been created and is ready to use.',
    `Registered email: ${payload.email}`,
    '',
    'Happy shopping!',
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildEmailVerificationEmail(
  payload: UserEmailVerificationRequestedPayload,
): RenderedEmail {
  const safeFirstName = escapeHtml(payload.firstName);
  const safeUrl = escapeHtml(payload.verificationUrl);
  const safeExpiresAt = escapeHtml(payload.expiresAt);
  const subject = 'Verify your email address — Scalable E-Commerce';

  const bodyHtml = [
    `<h1 style="margin:0 0 12px;font-size:22px;color:#111827;">Verify your email, ${safeFirstName}</h1>`,
    '<p style="margin:0 0 16px;">Please confirm your email address by clicking the button below.</p>',
    `<p style="margin:0 0 20px;"><a href="${safeUrl}" style="display:inline-block;background-color:#111827;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600;">Verify Email Address</a></p>`,
    '<p style="margin:0 0 8px;font-size:13px;color:#4b5563;">Or copy and paste this link into your browser:</p>',
    `<p style="margin:0 0 16px;font-size:13px;word-break:break-all;color:#1d4ed8;">${safeUrl}</p>`,
    `<p style="margin:0;font-size:12px;color:#6b7280;">This link expires at ${safeExpiresAt}. If you did not request this email, you can safely ignore it.</p>`,
  ].join('');

  const text = [
    `Hi ${payload.firstName},`,
    '',
    'Please verify your email address by opening the link below:',
    payload.verificationUrl,
    '',
    `This link expires at ${payload.expiresAt}. If you did not request this email, you can safely ignore it.`,
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildOrderCreatedEmail(
  firstName: string,
  payload: OrderCreatedPayload,
): RenderedEmail {
  const formattedTotal = formatCurrency(
    payload.totalAmountCents,
    payload.currency,
  );
  const subject = `Order Confirmed (#${payload.orderId})`;

  const itemRowsHtml = payload.items
    .map((item) => {
      const lineTotal = formatCurrency(
        item.unitPriceCents * item.quantity,
        payload.currency,
      );
      return [
        '<tr>',
        `<td style="padding:8px;border-bottom:1px solid #e5e7eb;">${escapeHtml(item.name)} <span style="color:#6b7280;font-size:12px;">(${escapeHtml(item.sku)})</span></td>`,
        `<td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center;">${item.quantity}</td>`,
        `<td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(lineTotal)}</td>`,
        '</tr>',
      ].join('');
    })
    .join('');

  const itemLinesText = payload.items.map((item) => {
    const lineTotal = formatCurrency(
      item.unitPriceCents * item.quantity,
      payload.currency,
    );
    return `- ${item.name} (${item.sku}) x${item.quantity}: ${lineTotal}`;
  });

  const bodyHtml = [
    `<h1 style="margin:0 0 12px;font-size:22px;color:#111827;">Thanks for your order, ${escapeHtml(firstName)}!</h1>`,
    `<p style="margin:0 0 12px;">We have received your order <strong>#${escapeHtml(payload.orderId)}</strong>.</p>`,
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:16px 0;">',
    '<thead>',
    '<tr style="background-color:#f9fafb;">',
    '<th style="padding:8px;text-align:left;border-bottom:1px solid #e5e7eb;">Item</th>',
    '<th style="padding:8px;text-align:center;border-bottom:1px solid #e5e7eb;">Qty</th>',
    '<th style="padding:8px;text-align:right;border-bottom:1px solid #e5e7eb;">Subtotal</th>',
    '</tr>',
    '</thead>',
    `<tbody>${itemRowsHtml}</tbody>`,
    '</table>',
    `<p style="margin:0 0 8px;"><strong>Total:</strong> ${escapeHtml(formattedTotal)}</p>`,
    `<p style="margin:0;"><strong>Shipping Address:</strong> ${escapeHtml(payload.shippingAddress)}</p>`,
  ].join('');

  const text = [
    `Thanks for your order, ${firstName}!`,
    '',
    `Order ID: #${payload.orderId}`,
    '',
    'Items:',
    ...itemLinesText,
    '',
    `Total: ${formattedTotal}`,
    `Shipping Address: ${payload.shippingAddress}`,
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildPaymentSucceededEmail(
  firstName: string,
  payload: PaymentSucceededPayload,
): RenderedEmail {
  const formattedAmount = formatCurrency(payload.amountCents, payload.currency);
  const subject = `Payment Receipt for Order #${payload.orderId}`;

  const bodyHtml = [
    `<h1 style="margin:0 0 12px;font-size:22px;color:#065f46;">Payment Received</h1>`,
    `<p style="margin:0 0 12px;">Hi ${escapeHtml(firstName)}, we have successfully processed your payment.</p>`,
    `<p style="margin:0 0 6px;"><strong>Order ID:</strong> #${escapeHtml(payload.orderId)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Payment ID:</strong> ${escapeHtml(payload.paymentId)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Amount Paid:</strong> ${escapeHtml(formattedAmount)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Reference:</strong> ${escapeHtml(payload.providerReference)}</p>`,
    `<p style="margin:0;"><strong>Paid At:</strong> ${escapeHtml(payload.paidAt)}</p>`,
  ].join('');

  const text = [
    `Hi ${firstName}, we have successfully processed your payment.`,
    '',
    `Order ID: #${payload.orderId}`,
    `Payment ID: ${payload.paymentId}`,
    `Amount Paid: ${formattedAmount}`,
    `Reference: ${payload.providerReference}`,
    `Paid At: ${payload.paidAt}`,
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildPaymentFailedEmail(
  firstName: string,
  payload: PaymentFailedPayload,
): RenderedEmail {
  const formattedAmount = formatCurrency(payload.amountCents, payload.currency);
  const subject = `Payment Failed for Order #${payload.orderId}`;

  const bodyHtml = [
    '<h1 style="margin:0 0 12px;font-size:22px;color:#991b1b;">Payment Unsuccessful</h1>',
    `<p style="margin:0 0 12px;">Hi ${escapeHtml(firstName)}, unfortunately your payment could not be completed.</p>`,
    `<p style="margin:0 0 6px;"><strong>Order ID:</strong> #${escapeHtml(payload.orderId)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Payment ID:</strong> ${escapeHtml(payload.paymentId)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Amount:</strong> ${escapeHtml(formattedAmount)}</p>`,
    `<p style="margin:0 0 12px;"><strong>Reason:</strong> ${escapeHtml(payload.reason)}</p>`,
    '<p style="margin:0;">Please review your payment method and try again.</p>',
  ].join('');

  const text = [
    `Hi ${firstName}, unfortunately your payment could not be completed.`,
    '',
    `Order ID: #${payload.orderId}`,
    `Payment ID: ${payload.paymentId}`,
    `Amount: ${formattedAmount}`,
    `Reason: ${payload.reason}`,
    '',
    'Please review your payment method and try again.',
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildOrderShippedEmail(
  firstName: string,
  payload: OrderShippedPayload,
): RenderedEmail {
  const subject = `Your Order #${payload.orderId} Has Shipped!`;

  const bodyHtml = [
    '<h1 style="margin:0 0 12px;font-size:22px;color:#111827;">Your Order Is On Its Way!</h1>',
    `<p style="margin:0 0 12px;">Hi ${escapeHtml(firstName)}, great news! Your order <strong>#${escapeHtml(payload.orderId)}</strong> has shipped.</p>`,
    `<p style="margin:0 0 6px;"><strong>Carrier:</strong> ${escapeHtml(payload.carrier)}</p>`,
    `<p style="margin:0 0 6px;"><strong>Tracking Number:</strong> ${escapeHtml(payload.trackingNumber)}</p>`,
    `<p style="margin:0;"><strong>Shipped At:</strong> ${escapeHtml(payload.shippedAt)}</p>`,
  ].join('');

  const text = [
    `Hi ${firstName}, great news! Your order #${payload.orderId} has shipped.`,
    '',
    `Carrier: ${payload.carrier}`,
    `Tracking Number: ${payload.trackingNumber}`,
    `Shipped At: ${payload.shippedAt}`,
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}

export function buildOrderCancelledEmail(
  firstName: string,
  payload: OrderCancelledEmailPayload,
): RenderedEmail {
  const subject = `Order Cancelled (#${payload.orderId})`;

  const bodyHtml = [
    '<h1 style="margin:0 0 12px;font-size:22px;color:#991b1b;">Order Cancelled</h1>',
    `<p style="margin:0 0 12px;">Hi ${escapeHtml(firstName)}, your order <strong>#${escapeHtml(payload.orderId)}</strong> has been cancelled.</p>`,
    `<p style="margin:0 0 12px;"><strong>Reason:</strong> ${escapeHtml(payload.reason)}</p>`,
    '<p style="margin:0;">If you were charged, any applicable refund will be processed automatically.</p>',
  ].join('');

  const text = [
    `Hi ${firstName}, your order #${payload.orderId} has been cancelled.`,
    '',
    `Reason: ${payload.reason}`,
    '',
    'If you were charged, any applicable refund will be processed automatically.',
  ].join('\n');

  return {
    subject,
    html: wrapHtmlLayout(subject, bodyHtml),
    text,
  };
}
