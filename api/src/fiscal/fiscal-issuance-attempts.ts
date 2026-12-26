import { EntityManager } from 'typeorm';
import { FiscalStatus } from '../orders/enums/order.enums';
import type { NormalizedInvoice } from './providers/fiscal-provider.contracts';

/**
 * SENDING: registered, the request is on its way. PROCESSING: the invoice
 * exists and waits for the tax authority. UNCERTAIN: no reliable answer.
 * AUTHORIZED: done. REJECTED: the invoice exists and was rejected. REFUSED:
 * the marketplace did not create an invoice.
 *
 * All but the last two keep the order locked for new requests, which the
 * database guarantees (uq_fiscal_issuance_active_order).
 */
export type IssuanceAttemptStatus =
  | 'SENDING'
  | 'PROCESSING'
  | 'UNCERTAIN'
  | 'AUTHORIZED'
  | 'REJECTED'
  | 'REFUSED';

/** A request still "being sent" after this was interrupted. */
export const STALE_SENDING = "interval '3 minutes'";

const attemptStatusOf = (status: FiscalStatus): IssuanceAttemptStatus =>
  status === FiscalStatus.REJECTED
    ? 'REJECTED'
    : status === FiscalStatus.AUTHORIZED || status === FiscalStatus.CANCELED
      ? 'AUTHORIZED'
      : 'PROCESSING';

/** An invoice of the order was found: the open request has its answer. */
export async function settleIssuanceAttempt(
  m: EntityManager,
  companyId: string,
  orderId: string,
  invoice: NormalizedInvoice,
) {
  const status = attemptStatusOf(invoice.status);
  const error = invoice.errors[0];
  await m.query(
    `WITH settled AS (
       UPDATE fiscal_issuance_attempts a
          SET status=$3::varchar, external_invoice_id=$4, error_code=$5, error_message=$6,
              finished_at=CASE WHEN $3::varchar='PROCESSING' THEN NULL ELSE now() END, updated_at=now()
        WHERE a.company_id=$1 AND a.status IN ('SENDING','PROCESSING','UNCERTAIN')
          AND a.id IN (SELECT x.attempt_id FROM fiscal_issuance_attempt_orders x
                        WHERE x.company_id=$1 AND x.order_id=$2 AND x.active)
        RETURNING a.id)
     UPDATE fiscal_issuance_attempt_orders o SET active=false
       FROM settled s WHERE o.attempt_id=s.id AND $3::varchar='REJECTED'`,
    [
      companyId,
      orderId,
      status,
      invoice.externalId,
      error?.code || null,
      error?.message || null,
    ],
  );
}
