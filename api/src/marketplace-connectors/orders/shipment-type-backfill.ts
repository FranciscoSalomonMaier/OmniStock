import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  FILL_SHIPMENT_TYPE_JOB,
  FillShipmentTypeJob,
} from './marketplace-order.jobs';

const PAID_ORDERS = `
    FROM orders o
    JOIN sales_channel_connections c ON c.id=o.sales_channel_connection_id AND c.company_id=o.company_id
    JOIN sales_channels ch ON ch.id=c.sales_channel_id AND ch.code='MERCADO_LIVRE'
LEFT JOIN LATERAL (
      SELECT s.external_shipment_id, s.logistic_type FROM order_shipments s
       WHERE s.order_id=o.id AND s.company_id=o.company_id
       ORDER BY s.created_at DESC LIMIT 1) s ON true
   WHERE o.payment_status='PAID' AND o.status<>'CANCELED'
     AND ($1::uuid IS NULL OR c.id=$1::uuid)`;

export interface ShipmentTypeCandidate {
  companyId: string;
  orderId: string;
  connectionId: string;
  account: string;
}

/** Paid orders with a shipment whose type is unknown: running again resumes. */
export function ordersWithoutShipmentType(
  db: DataSource,
  connectionId: string | null = null,
) {
  return db.query<ShipmentTypeCandidate[]>(
    `SELECT o.company_id AS "companyId", o.id AS "orderId", c.id AS "connectionId", c.display_name AS account
     ${PAID_ORDERS}
       AND s.external_shipment_id IS NOT NULL AND s.logistic_type IS NULL
       AND c.status='CONNECTED'
     ORDER BY COALESCE(o.purchased_at,o.created_at) DESC, o.id`,
    [connectionId],
  );
}

export function paidOrdersByShipmentType(
  db: DataSource,
  connectionId: string | null = null,
) {
  return db.query<
    Array<{ account: string; type: string; total: number; last30: number }>
  >(
    `SELECT c.display_name AS account,
            CASE WHEN s.external_shipment_id IS NULL THEN 'NO_SHIPMENT'
                 ELSE COALESCE(s.logistic_type,'UNKNOWN') END AS type,
            count(*)::int AS total,
            (count(*) FILTER (WHERE COALESCE(o.purchased_at,o.created_at) > now() - interval '30 days'))::int AS last30
     ${PAID_ORDERS}
     GROUP BY c.id, c.display_name, 2 ORDER BY 1, 3 DESC, 2`,
    [connectionId],
  );
}

/** One read per order, spread over time so daily imports keep flowing. */
export async function enqueueShipmentTypes(
  queue: Queue,
  orders: ShipmentTypeCandidate[],
  intervalMs = 1_000,
) {
  for (const [position, o] of orders.entries()) {
    const data: FillShipmentTypeJob = {
      companyId: o.companyId,
      marketplaceAccountId: o.connectionId,
      orderId: o.orderId,
      correlationId: randomUUID(),
    };
    await queue.add(FILL_SHIPMENT_TYPE_JOB, data, {
      jobId: `shipment-type-${o.orderId}`,
      delay: position * intervalMs,
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
      // Nothing is kept, so a later run can enqueue the same order again.
      removeOnComplete: true,
      removeOnFail: true,
    });
  }
}
