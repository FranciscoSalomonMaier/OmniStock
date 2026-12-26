import { FiscalStatus } from '../../orders/enums/order.enums';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';

/**
 * Fiscal operations are kept apart on purpose: querying an invoice, issuing
 * one, importing an external XML and acting in the marketplace panel are
 * different things with different effects.
 */
export enum FiscalOperation {
  QUERY_INVOICE = 'QUERY_INVOICE',
  DOWNLOAD_XML = 'DOWNLOAD_XML',
  DOWNLOAD_DANFE = 'DOWNLOAD_DANFE',
  PREPARE_FISCAL_DATA = 'PREPARE_FISCAL_DATA',
  REQUEST_ISSUANCE = 'REQUEST_ISSUANCE',
  IMPORT_XML = 'IMPORT_XML',
  CANCEL_INVOICE = 'CANCEL_INVOICE',
  CORRECTION_LETTER = 'CORRECTION_LETTER',
}

/** How the channel performs an operation, independent of Omni. */
export enum FiscalCapabilityMode {
  /** The channel offers an API for it. */
  API = 'API',
  /** The channel does it by itself; there is nothing to trigger. */
  AUTOMATIC = 'AUTOMATIC',
  /** Only possible by the seller in the channel's own panel. */
  MANUAL = 'MANUAL',
  /** Not available for this channel or scenario. */
  UNSUPPORTED = 'UNSUPPORTED',
}

export interface FiscalCapability {
  mode: FiscalCapabilityMode;
  /**
   * Omni actually performs it. Only an API capability can be implemented, and
   * only an implemented capability may be offered as a working action.
   */
  implemented: boolean;
  /** What the seller has to do, in Portuguese, when Omni cannot do it. */
  guidance: string | null;
  /** Official documentation the capability is based on. */
  reference: string | null;
}

export type FiscalCapabilities = Record<FiscalOperation, FiscalCapability>;

export interface FiscalCapabilityContext {
  /**
   * Marketplace logistic type of the shipment (e.g. Mercado Livre
   * `fulfillment`, `cross_docking`). Null when unknown.
   */
  logisticType: string | null;
  /** Both issuance switches are on for the account. */
  issuanceEnabled?: boolean;
}

/**
 * Fiscal side of a sales channel. Providers only declare capabilities here;
 * operations are added as separate, optional contracts when a provider
 * really implements them, so no provider is forced to fake an operation.
 */
export interface FiscalProvider {
  readonly channelCode: SalesChannelCode | null;
  readonly name: string;
  getCapabilities(context: FiscalCapabilityContext): FiscalCapabilities;
}

export const capability = (
  mode: FiscalCapabilityMode,
  options: Partial<Omit<FiscalCapability, 'mode'>> = {},
): FiscalCapability => {
  const implemented = options.implemented ?? false;
  if (implemented && mode !== FiscalCapabilityMode.API)
    throw new Error('Only an API capability can be implemented.');
  return {
    mode,
    implemented,
    guidance: options.guidance ?? null,
    reference: options.reference ?? null,
  };
};

/** Can be offered to the user as a working action in Omni. */
export const isActionable = (c: FiscalCapability) =>
  c.mode === FiscalCapabilityMode.API && c.implemented;

/** An invoice as Omni understands it, already sanitized. */
export interface NormalizedInvoice {
  externalId: string;
  status: FiscalStatus;
  /** SEFAZ environment reported by the provider; UNKNOWN when absent. */
  environment: 'PRODUCTION' | 'HOMOLOGATION' | 'UNKNOWN';
  externalStatus: string | null;
  transactionType: string | null;
  number: string | null;
  series: string | null;
  accessKey: string | null;
  protocol: string | null;
  issuedAt: Date | null;
  authorizedAt: Date | null;
  canceledAt: Date | null;
  xmlAvailable: boolean;
  errors: Array<{ code: string; message: string }>;
}

export interface InvoiceQueryInput {
  accessToken: string;
  /** Marketplace account (seller) id. */
  accountId: string;
  externalOrderId: string;
}

/** Optional contract: only providers that can query invoices implement it. */
export interface InvoiceQueryProvider extends FiscalProvider {
  /** Returns null when the marketplace has no invoice for the order yet. */
  queryOrderInvoice(
    input: InvoiceQueryInput,
  ): Promise<NormalizedInvoice | null>;
}

export const canQueryInvoices = (
  p: FiscalProvider,
): p is InvoiceQueryProvider =>
  typeof (p as Partial<InvoiceQueryProvider>).queryOrderInvoice === 'function';

export interface XmlDownloadInput {
  accessToken: string;
  accountId: string;
  /** Invoice id at the provider (fiscal_documents.external_invoice_id). */
  externalInvoiceId: string;
}

/** Optional contract: providers that serve the authorized NF-e XML. */
export interface XmlDownloadProvider extends FiscalProvider {
  /** Raw authorized XML, or null when the provider has none for the invoice. */
  downloadAuthorizedXml(input: XmlDownloadInput): Promise<Buffer | null>;
}

export const canDownloadXml = (p: FiscalProvider): p is XmlDownloadProvider =>
  typeof (p as Partial<XmlDownloadProvider>).downloadAuthorizedXml ===
  'function';

interface ProviderAsk {
  accessToken: string;
  accountId: string;
}
/**
 * RELEASED: the marketplace is waiting for the invoice. WAITING: not yet.
 * PASSED: beyond the invoice step. UNKNOWN: the answer does not tell.
 */
export interface ShipmentRelease {
  state: 'RELEASED' | 'WAITING' | 'PASSED' | 'CANCELED' | 'UNKNOWN';
  /** When the marketplace expects to release it, as it was sent. */
  releaseDate: string | null;
}
/** Optional contract: reads that tell whether an invoice could be requested. */
export interface IssuanceCheckProvider extends FiscalProvider {
  /** External ids of this seller's orders that go in the shipment. */
  shipmentOrders(
    input: ProviderAsk & { externalShipmentId: string },
  ): Promise<string[]>;
  /** Whether the marketplace already asks for the invoice of the shipment. */
  shipmentRelease(
    input: ProviderAsk & { externalShipmentId: string },
  ): Promise<ShipmentRelease>;
  /** Whether the marketplace has all fiscal data of the listing. */
  canInvoiceListing(
    input: ProviderAsk & {
      externalItemId: string;
      externalVariationId: string | null;
    },
  ): Promise<boolean>;
}

export const canCheckIssuance = (
  p: FiscalProvider,
): p is IssuanceCheckProvider =>
  typeof (p as Partial<IssuanceCheckProvider>).canInvoiceListing === 'function';

/**
 * INVOICE: the marketplace created it, in whatever status. REFUSED: it
 * answered that nothing was created. UNCERTAIN: anything else, including no
 * answer; the invoice may exist.
 */
export type IssuanceAnswer =
  | { outcome: 'INVOICE'; invoice: NormalizedInvoice }
  | { outcome: 'REFUSED' | 'UNCERTAIN'; code: string; message: string };

/** Optional contract: providers that issue real invoices. */
export interface IssuanceProvider extends FiscalProvider {
  /** One invoice for all the orders. Sends at most one request; never throws
   * after sending. */
  requestIssuance(
    input: ProviderAsk & { externalOrderIds: string[] },
  ): Promise<IssuanceAnswer>;
}

export const canRequestIssuance = (p: FiscalProvider): p is IssuanceProvider =>
  typeof (p as Partial<IssuanceProvider>).requestIssuance === 'function';
