export const FISCAL_SYNC_QUEUE = 'fiscal-sync';
export enum FiscalSyncSource {
  MANUAL = 'MANUAL',
  RECONCILIATION = 'RECONCILIATION',
  BILLING_OUTBOX = 'BILLING_OUTBOX',
  /** One-off lookup of old orders (database/backfill-old-invoices). */
  BACKFILL = 'BACKFILL',
  /** Lookup made by the user's pre-issuance check. */
  ISSUANCE_CHECK = 'ISSUANCE_CHECK',
  /** Invoice requested by a person in Omni. */
  ISSUANCE = 'ISSUANCE',
}
export interface SyncOrderInvoiceJob {
  companyId: string;
  orderId: string;
  source: FiscalSyncSource;
  correlationId: string;
}
export interface FetchInvoiceXmlJob {
  companyId: string;
  documentId: string;
  source: FiscalSyncSource;
  correlationId: string;
}

/** Schedules the retrieval of an authorized XML outside the request. */
export abstract class FiscalXmlScheduler {
  abstract scheduleXml(
    companyId: string,
    documentId: string,
    source: FiscalSyncSource,
  ): Promise<unknown>;
}

/** Schedules an invoice lookup (read only) outside the request. */
export abstract class FiscalLookupScheduler {
  abstract enqueue(
    companyId: string,
    orderId: string,
    source: FiscalSyncSource,
    delay?: number,
  ): Promise<unknown>;
}
