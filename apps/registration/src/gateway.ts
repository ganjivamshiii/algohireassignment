import { createHmac, timingSafeEqual } from 'node:crypto';
import { httpJson } from '@ph/common';
import { config } from './db';

/**
 * HTTP client for the external payment gateway plus webhook signature checking.
 * Our payment id is used as the gateway orderId (and refundId as its refund key),
 * so every call is naturally idempotent on the gateway side. Short timeouts:
 * callers treat a timeout as "unknown" and reconcile later rather than block.
 */
export const gateway = {
  createOrder(orderId: string, amount: number, meta: Record<string, string>) {
    return httpJson<{ orderId: string; payUrl: string }>(`${config.gatewayUrl}/orders`, {
      body: { orderId, amount, callbackUrl: config.callbackUrl, meta },
      timeoutMs: 3000,
    });
  },
  status(orderId: string) {
    return httpJson<{ orderId: string; status: 'CREATED' | 'SUCCESS' | 'FAILED' | 'CANCELLED'; txnId?: string }>(
      `${config.gatewayUrl}/orders/${orderId}`,
      { timeoutMs: 3000 },
    );
  },
  cancel(orderId: string) {
    return httpJson<{ orderId: string; status: string; txnId?: string }>(`${config.gatewayUrl}/orders/${orderId}/cancel`, {
      method: 'POST',
      body: {},
      timeoutMs: 3000,
    });
  },
  refund(refundId: string, orderId: string, amount: number) {
    return httpJson<{ refundId: string; status: string }>(`${config.gatewayUrl}/refunds`, {
      body: { refundId, orderId, amount },
      timeoutMs: 5000,
    });
  },
};

/** HMAC-SHA256 over the raw request body; constant-time compare to avoid timing leaks. */
export function verifySignature(rawBody: string, signature: string | undefined): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', config.gatewaySecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
