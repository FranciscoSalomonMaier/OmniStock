import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { FiscalSyncSource } from './fiscal-sync.jobs';
import { FiscalSyncQueueService } from './fiscal-sync.processor';

const DEFAULT_INTERVAL_MS = 1_000;

export interface BackfillOrder {
  companyId: string;
  orderId: string;
  connectionId: string;
  account: string;
}
export interface BackfillDocument {
  companyId: string;
  documentId: string;
}

/** Same eligibility as the reconciliation, for orders outside its window. */
const OLD_ORDERS = `
    FROM orders o
    JOIN sales_channel_connections c ON c.id=o.sales_channel_connection_id AND c.company_id=o.company_id
    JOIN sales_channels ch ON ch.id=c.sales_channel_id
LEFT JOIN order_fiscal_data f ON f.order_id=o.id AND f.company_id=o.company_id
LEFT JOIN fiscal_channel_settings s ON s.sales_channel_connection_id=c.id AND s.company_id=o.company_id
   WHERE o.payment_status='PAID' AND o.status<>'CANCELED'
     AND o.external_order_id IS NOT NULL AND c.external_account_id IS NOT NULL
     AND COALESCE(o.purchased_at,o.created_at) <= now() - interval '30 days'
     AND c.status='CONNECTED'
     AND (s.invoicing_status='ENABLED'
          OR (COALESCE(s.invoicing_status,'UNKNOWN')='UNKNOWN' AND ch.code::text = ANY($1::text[])))
     AND ($2::uuid IS NULL OR c.id=$2::uuid)`;

/** Never looked up, or whose last lookup failed: running again resumes. */
export function oldOrdersToQuery(
  db: DataSource,
  channels: string[],
  connectionId: string | null = null,
) {
  return db.query<BackfillOrder[]>(
    `SELECT o.company_id AS "companyId", o.id AS "orderId", c.id AS "connectionId", c.display_name AS account
     ${OLD_ORDERS}
       AND COALESCE(f.fiscal_status,o.fiscal_status) IN ('NOT_ISSUED','PENDING','WAITING_MARKETPLACE','PROCESSING','ERROR')
       AND (f.last_checked_at IS NULL OR f.last_error_code IS NOT NULL)
     ORDER BY COALESCE(o.purchased_at,o.created_at) DESC, o.id`,
    [channels, connectionId],
  );
}

/** Authorized invoices of those orders whose XML is not stored yet. */
export function oldInvoicesWithoutXml(
  db: DataSource,
  channels: string[],
  connectionId: string | null = null,
) {
  return db.query<BackfillDocument[]>(
    `SELECT DISTINCT d.company_id AS "companyId", d.id AS "documentId"
       FROM fiscal_documents d
       JOIN fiscal_document_orders l ON l.fiscal_document_id=d.id AND l.company_id=d.company_id
      WHERE d.status='AUTHORIZED' AND d.access_key IS NOT NULL AND d.xml_storage_key IS NULL
        AND l.order_id IN (SELECT o.id ${OLD_ORDERS})
      ORDER BY 2`,
    [channels, connectionId],
  );
}

export function oldOrdersByStatus(
  db: DataSource,
  channels: string[],
  connectionId: string | null = null,
) {
  return db.query<Array<{ account: string; status: string; total: number }>>(
    `SELECT c.display_name AS account, o.fiscal_status AS status, count(*)::int AS total
     ${OLD_ORDERS}
     GROUP BY 1, 2 ORDER BY 1, 3 DESC`,
    [channels, connectionId],
  );
}

/**
 * One job per order or document, one every `intervalMs`, so the daily lookups
 * keep flowing. A job that already failed keeps its id in Redis and would
 * block a new one, so it is removed first.
 */
export async function enqueueBackfill(
  queue: Queue,
  orders: BackfillOrder[],
  documents: BackfillDocument[],
  intervalMs = DEFAULT_INTERVAL_MS,
) {
  const jobs = new FiscalSyncQueueService(queue);
  const dropFailed = async (jobId: string) => {
    const job = await queue.getJob(jobId);
    if (job && (await job.isFailed())) await job.remove();
  };
  let position = 0;
  for (const o of orders) {
    await dropFailed(`fiscal-sync-${o.orderId}`);
    await jobs.enqueue(
      o.companyId,
      o.orderId,
      FiscalSyncSource.BACKFILL,
      position++ * intervalMs,
    );
  }
  for (const d of documents) {
    await dropFailed(`fiscal-xml-${d.documentId}`);
    await jobs.scheduleXml(
      d.companyId,
      d.documentId,
      FiscalSyncSource.BACKFILL,
      position++ * intervalMs,
    );
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseBackfillArgs(args: string[]) {
  let apply = false;
  let connectionId: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') apply = true;
    else if (args[i] === '--connection-id' && UUID.test(args[i + 1] ?? ''))
      connectionId = args[++i];
    else throw new Error('Use [--connection-id UUID] [--apply].');
  }
  return { apply, connectionId };
}
