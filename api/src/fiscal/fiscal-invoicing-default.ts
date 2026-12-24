import { ChannelInvoicingStatus } from './entities/fiscal-channel-setting.entity';
import {
  FiscalOperation,
  type FiscalProvider,
} from './providers/fiscal-provider.contracts';

/** Where the effective status came from: the seller's choice or the default. */
export type InvoicingStatusSource = 'DECLARED' | 'DEFAULT';

/**
 * Channels whose invoices the Omni can already look up start with the
 * marketplace biller assumed on: the automatic lookup runs until someone
 * turns it off for the account. Other channels stay UNKNOWN.
 */
export function defaultInvoicingStatus(
  provider: FiscalProvider,
): ChannelInvoicingStatus {
  return provider.getCapabilities({ logisticType: null })[
    FiscalOperation.QUERY_INVOICE
  ].implemented
    ? ChannelInvoicingStatus.ENABLED
    : ChannelInvoicingStatus.UNKNOWN;
}

/** A declared ENABLED/NOT_ENABLED wins; no row (or UNKNOWN) means the default. */
export function effectiveInvoicingStatus(
  provider: FiscalProvider,
  declared: ChannelInvoicingStatus | null | undefined,
): { status: ChannelInvoicingStatus; source: InvoicingStatusSource } {
  if (declared && declared !== ChannelInvoicingStatus.UNKNOWN)
    return { status: declared, source: 'DECLARED' };
  return { status: defaultInvoicingStatus(provider), source: 'DEFAULT' };
}
