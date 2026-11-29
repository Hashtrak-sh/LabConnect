'use client';

import { Alert, Button } from '@labconnect/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect } from 'react';
import type messages from '../../../messages/en.json';
import {
  type FakeCheckoutState,
  fakeCheckoutAction,
  type PayState,
  startPaymentAction,
} from './pay-actions';

type PayText = typeof messages.pay;

function SignInAgain({ text, message }: { text: PayText; message: string }) {
  return (
    <Alert tone="warning">
      <p>{message}</p>
      <Link href="/sign-in">{text.signInAgain}</Link>
    </Alert>
  );
}

function PayNoticeView({ state, text }: { state: PayState; text: PayText }) {
  switch (state.notice) {
    case undefined:
      return null;
    case 'signed-out':
      return <SignInAgain text={text} message={text.noticeSignedOut} />;
    case 'forbidden':
      return <Alert tone="danger">{text.noticeForbidden}</Alert>;
    case 'not-payable':
      return <Alert tone="warning">{text.noticeNotPayable}</Alert>;
    case 'unavailable':
      return (
        <Alert tone="warning">
          <p className="font-semibold">{text.unavailableTitle}</p>
          <p>{text.unavailableText}</p>
        </Alert>
      );
    case 'busy':
      return <Alert tone="info">{text.noticeBusy}</Alert>;
    default:
      return <Alert tone="danger">{text.noticeFailed}</Alert>;
  }
}

/** Board L1's "Pay ₹…" button. The amount on it is for reading only: the API charges the booking total. */
export function PayButton({
  text,
  bookingId,
  label,
  initialKey,
}: {
  text: PayText;
  bookingId: string;
  label: string;
  initialKey: string;
}) {
  const [state, action, pending] = useActionState<PayState, FormData>(startPaymentAction, {
    key: initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <PayNoticeView state={state} text={text} />
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="key" value={state.key} />
      <Button type="submit" size="lg" loading={pending}>
        {pending ? text.handOff : label}
      </Button>
    </form>
  );
}

function CheckoutNotice({ state, text }: { state: FakeCheckoutState; text: PayText }) {
  switch (state.notice) {
    case undefined:
      return null;
    case 'signed-out':
      return <SignInAgain text={text} message={text.noticeSignedOut} />;
    case 'forbidden':
    case 'not-found':
      return <Alert tone="danger">{text.checkoutNotFound}</Alert>;
    case 'finished':
      return <Alert tone="info">{text.checkoutFinished}</Alert>;
    default:
      return <Alert tone="danger">{text.noticeFailed}</Alert>;
  }
}

/** The test checkout's three ways out (fake gateway only). */
export function FakeCheckoutForm({
  text,
  orderRef,
  amountLabel,
  initialKey,
}: {
  text: PayText;
  orderRef: string;
  amountLabel: string;
  initialKey: string;
}) {
  const [state, action, pending] = useActionState<FakeCheckoutState, FormData>(fakeCheckoutAction, {
    key: initialKey,
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      <CheckoutNotice state={state} text={text} />
      <input type="hidden" name="orderRef" value={orderRef} />
      <input type="hidden" name="key" value={state.key} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="outcome" value="CAPTURED" loading={pending}>
          {text.checkoutPay.replace('{amount}', amountLabel)}
        </Button>
        <Button type="submit" name="outcome" value="FAILED" variant="secondary" disabled={pending}>
          {text.checkoutDecline}
        </Button>
        <Button type="submit" name="outcome" value="BACK" variant="ghost" disabled={pending}>
          {text.checkoutBack}
        </Button>
      </div>
    </form>
  );
}

/**
 * Keeps the return page looking while the payment is confirmed: after a short wait it loads the
 * same page with one more try. The page itself decides when to stop (board L1 "Timed out").
 */
export function ReturnPoll({ nextHref, delayMs }: { nextHref: string; delayMs: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setTimeout(() => {
      router.replace(nextHref);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [router, nextHref, delayMs]);
  return null;
}
