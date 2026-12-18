export const FISCAL_SYNC_QUEUE = 'fiscal-sync';
export enum FiscalSyncSource {
  MANUAL = 'MANUAL',
  RECONCILIATION = 'RECONCILIATION',
  BILLING_OUTBOX = 'BILLING_OUTBOX',
}
export interface SyncOrderInvoiceJob {
  companyId: string;
  orderId: string;
  source: FiscalSyncSource;
  correlationId: string;
}
