import { FiscalStatus } from '../../orders/enums/order.enums';
import type { MercadoLivreInvoice } from '../../marketplace-connectors/mercado-livre/mercado-livre.types';
import type { NormalizedInvoice } from './fiscal-provider.contracts';

const text = (v: unknown, max: number) =>
  typeof v === 'string' || typeof v === 'number'
    ? String(v)
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, max) || null
    : null;
const date = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
};
/** Removes anything that looks like a CPF/CNPJ or a token from provider text. */
export const sanitizeProviderText = (v: unknown, max = 300) =>
  (text(v, 1000) ?? '')
    .replace(/APP_USR-[\w-]+/g, '[oculto]')
    .replace(/\d{11,14}|\d{2,3}\.\d{3}\.\d{3}[/-]?\d{0,4}-?\d{2}/g, '[doc]')
    .slice(0, max);

/**
 * Maps the Faturador status. Only an authorized invoice that carries a valid
 * 44-digit access key counts as AUTHORIZED; anything not understood stays
 * PROCESSING with its raw status kept for inspection.
 */
export function mapMercadoLivreInvoice(
  invoice: MercadoLivreInvoice,
): NormalizedInvoice {
  const externalId = text(invoice.id, 80);
  if (!externalId) throw new Error('Nota sem identificador.');
  const raw = (
    text(invoice.status, 60) ??
    text(invoice.transaction_status, 60) ??
    ''
  ).toLowerCase();
  const a = invoice.attributes ?? {};
  const key = text(a.invoice_key, 60);
  const accessKey = key && /^\d{44}$/.test(key) ? key : null;
  const errors = (invoice.errors ?? []).slice(0, 5).map((e) => ({
    code: sanitizeProviderText(e?.code, 40),
    message: sanitizeProviderText(e?.description, 300),
  }));
  let status: FiscalStatus;
  if (['canceled', 'cancelled'].includes(raw)) status = FiscalStatus.CANCELED;
  else if (raw === 'authorized')
    status = accessKey ? FiscalStatus.AUTHORIZED : FiscalStatus.PROCESSING;
  else if (['rejected', 'denied', 'error', 'failed'].includes(raw))
    status = FiscalStatus.REJECTED;
  else status = FiscalStatus.PROCESSING;
  const env = text(a.environment_type, 30)?.toLowerCase();
  return {
    externalId,
    status,
    environment:
      env === 'production'
        ? 'PRODUCTION'
        : env === 'homologation'
          ? 'HOMOLOGATION'
          : 'UNKNOWN',
    externalStatus: raw || null,
    transactionType:
      text(invoice.fiscal_data?.transaction_type, 40)?.toLowerCase() ?? null,
    number: text(invoice.invoice_number, 30),
    series: text(invoice.invoice_series, 10),
    accessKey,
    protocol: text(a.protocol, 60),
    issuedAt: date(invoice.issued_date),
    authorizedAt:
      status === FiscalStatus.AUTHORIZED ? date(a.authorization_date) : null,
    canceledAt:
      status === FiscalStatus.CANCELED ? date(a.cancellation_date) : null,
    xmlAvailable:
      status === FiscalStatus.AUTHORIZED && !!text(a.xml_location, 300),
    errors,
  };
}
