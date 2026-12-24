import { Injectable } from '@nestjs/common';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import {
  FiscalOperation,
  type FiscalProvider,
} from './fiscal-provider.contracts';
import { MercadoLivreFiscalProvider } from './mercado-livre-fiscal.provider';
import { UnsupportedFiscalProvider } from './unsupported-fiscal.provider';

@Injectable()
export class FiscalProviderRegistry {
  private readonly providers = new Map<SalesChannelCode, FiscalProvider>();
  private readonly fallback = new UnsupportedFiscalProvider();
  constructor(mercadoLivre: MercadoLivreFiscalProvider) {
    this.register(mercadoLivre);
  }
  register(provider: FiscalProvider) {
    if (!provider.channelCode)
      throw new Error('Fiscal provider without channel.');
    if (this.providers.has(provider.channelCode))
      throw new Error(`Duplicated fiscal provider: ${provider.channelCode}`);
    this.providers.set(provider.channelCode, provider);
  }
  /** Channels without a fiscal integration get an all-unsupported provider. */
  get(code: SalesChannelCode | null | undefined): FiscalProvider {
    return (code && this.providers.get(code)) || this.fallback;
  }
  /** Channels whose invoice lookup is implemented (biller on by default). */
  invoiceQueryChannels(): SalesChannelCode[] {
    return [...this.providers.values()]
      .filter(
        (p) =>
          p.getCapabilities({ logisticType: null })[
            FiscalOperation.QUERY_INVOICE
          ].implemented,
      )
      .map((p) => p.channelCode as SalesChannelCode);
  }
}
