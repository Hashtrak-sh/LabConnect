import { describe, expect, it } from 'vitest';
import {
  checkoutHref,
  labelFormatOf,
  payNotice,
  RETURN_POLL_LIMIT,
  returnState,
  shortCodeLabel,
  triesOf,
  type PaymentCheckout,
} from './pay-model';

const ORDER = '01930000-0000-7000-8000-0000000000aa';

function checkout(gateway: 'FAKE' | 'ICICI'): PaymentCheckout {
  return {
    paymentOrder: {
      id: ORDER,
      bookingId: '01930000-0000-7000-8000-0000000000bb',
      attemptNo: 1,
      gateway,
      status: 'PENDING',
      amount: { amountPaise: 354000, currency: 'INR' },
      checkoutExpiresAt: null,
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
    },
    gatewayCheckout: {},
  };
}

describe('the payment return page (board L1)', () => {
  it('reads the order status, never anything the browser brought back', () => {
    expect(returnState('CAPTURED', 0)).toBe('paid');
    expect(returnState('FAILED', 0)).toBe('failed');
    expect(returnState('CREATED', 0)).toBe('not-completed');
    expect(returnState('EXPIRED', 0)).toBe('timed-out');
  });

  it('keeps confirming a pending order, then says timed out', () => {
    expect(returnState('PENDING', 0)).toBe('confirming');
    expect(returnState('PENDING', RETURN_POLL_LIMIT - 1)).toBe('confirming');
    expect(returnState('PENDING', RETURN_POLL_LIMIT)).toBe('timed-out');
  });

  it('says "not completed" when the customer came back without paying, but never hides a capture', () => {
    expect(returnState('PENDING', 0, true)).toBe('not-completed');
    expect(returnState('CAPTURED', 0, true)).toBe('paid');
    expect(returnState('FAILED', 0, true)).toBe('failed');
  });

  it('reads ?tries= as a small whole number only', () => {
    expect(triesOf('3')).toBe(3);
    expect(triesOf('99')).toBe(RETURN_POLL_LIMIT);
    expect(triesOf('-1')).toBe(0);
    expect(triesOf(undefined)).toBe(0);
    expect(triesOf(['2'])).toBe(0);
  });
});

describe('starting a payment', () => {
  it('sends the fake gateway to the test checkout page, and has nothing for another gateway', () => {
    expect(checkoutHref(checkout('FAKE'))).toBe(`/payments/checkout?orderRef=${ORDER}`);
    expect(checkoutHref(checkout('ICICI'))).toBeNull();
  });

  it('turns API refusals into the page messages', () => {
    expect(payNotice({ status: 403 })).toBe('forbidden');
    expect(payNotice({ status: 409, code: 'INVALID_STATE_TRANSITION' })).toBe('not-payable');
    expect(payNotice({ status: 409, code: 'REQUEST_IN_PROGRESS' })).toBe('busy');
    expect(payNotice({ status: 503, code: 'GATEWAY_UNAVAILABLE' })).toBe('unavailable');
    expect(payNotice({ status: 500 })).toBe('failed');
  });
});

describe('labels', () => {
  it('prints a short code in two groups and knows the two formats', () => {
    expect(shortCodeLabel('H2P8RT')).toBe('H2P-8RT');
    expect(labelFormatOf('THERMAL_50x25')).toBe('THERMAL_50x25');
    expect(labelFormatOf('A5')).toBe('A4');
  });
});
