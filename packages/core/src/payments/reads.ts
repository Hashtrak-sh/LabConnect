import type { GatewayCode, Prisma } from '@labconnect/database';
import type { PaymentAttempt } from './attempts.js';

interface OrderRow {
  id: string;
  booking_id: string;
  attempt_no: number;
  gateway: GatewayCode;
  status: string;
  amount_paise: bigint;
  checkout_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `o.id::text AS id, o.booking_id::text AS booking_id, o.attempt_no,
  o.gateway::text AS gateway, o.status::text AS status, o.amount_paise, o.checkout_expires_at,
  o.created_at, o.updated_at`;

function toAttempt(row: OrderRow): PaymentAttempt {
  return {
    id: row.id,
    bookingId: row.booking_id,
    attemptNo: row.attempt_no,
    gateway: row.gateway,
    status: row.status,
    amountPaise: row.amount_paise,
    checkoutExpiresAt: row.checkout_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * A page of the booking's payment attempts, newest first (`listPaymentOrders`). The cursor is the
 * attempt number of the last item of the previous page. Run it after the booking read has shown
 * that the caller may see the booking; row-level security keeps it to the booking's parties.
 */
export async function listBookingPaymentAttempts(
  tx: Prisma.TransactionClient,
  bookingId: string,
  page: { limit: number; beforeAttemptNo?: number },
): Promise<{ attempts: PaymentAttempt[]; nextBeforeAttemptNo: number | null }> {
  const rows = await tx.$queryRawUnsafe<OrderRow[]>(
    `SELECT ${COLUMNS} FROM payment_order o
      WHERE o.booking_id = $1::uuid AND ($2::int IS NULL OR o.attempt_no < $2::int)
      ORDER BY o.attempt_no DESC LIMIT $3`,
    bookingId,
    page.beforeAttemptNo ?? null,
    page.limit + 1,
  );
  const more = rows.length > page.limit;
  const attempts = rows.slice(0, page.limit).map(toAttempt);
  const last = attempts.at(-1);
  return { attempts, nextBeforeAttemptNo: more && last ? last.attemptNo : null };
}

/** A payment attempt with what the customer-side checks need: the booking's requester and the starter. */
export interface CustomerPaymentAttempt {
  attempt: PaymentAttempt;
  customerOrgId: string;
  requesterUserId: string;
  initiatedByUserId: string;
  gatewayOrderRef: string | null;
}

/**
 * One payment attempt as its customer organisation reads it (`getPaymentReturnStatus`,
 * `setFakePaymentOutcome`), or `null` when it is not in the caller's scope. Run it in the
 * caller's tenant context.
 */
export async function findCustomerPaymentAttempt(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<CustomerPaymentAttempt | null> {
  const rows = await tx.$queryRawUnsafe<
    (OrderRow & {
      customer_org_id: string;
      requester_user_id: string;
      initiated_by_user_id: string;
      gateway_order_ref: string | null;
    })[]
  >(
    `SELECT ${COLUMNS}, o.customer_org_id::text AS customer_org_id,
            b.requester_user_id::text AS requester_user_id,
            o.initiated_by_user_id::text AS initiated_by_user_id, o.gateway_order_ref
       FROM payment_order o JOIN booking b ON b.id = o.booking_id
      WHERE o.id = $1::uuid`,
    orderId,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    attempt: toAttempt(row),
    customerOrgId: row.customer_org_id,
    requesterUserId: row.requester_user_id,
    initiatedByUserId: row.initiated_by_user_id,
    gatewayOrderRef: row.gateway_order_ref,
  };
}

/** Whether the customer organisation lets requesters pay (`customer_settings.requester_can_pay`, ROLES_AND_PERMISSIONS note 3). */
export async function requesterCanPay(
  tx: Prisma.TransactionClient,
  customerOrgId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ requester_can_pay: boolean }[]>`
    SELECT requester_can_pay FROM customer_settings
     WHERE organisation_id = ${customerOrgId}::uuid LIMIT 1`;
  return rows[0]?.requester_can_pay ?? false;
}

/** The stored row of a gateway event, by the gateway's event id; `null` if it was not stored. */
export async function gatewayEventRowId(
  tx: Prisma.TransactionClient,
  gateway: GatewayCode,
  eventId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM gateway_webhook_event
     WHERE gateway = ${gateway}::gateway_code AND event_id = ${eventId}`;
  return rows[0]?.id ?? null;
}
