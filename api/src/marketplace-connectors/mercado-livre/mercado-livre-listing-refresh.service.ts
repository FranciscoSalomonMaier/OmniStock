import { Injectable } from '@nestjs/common';
import { SalesChannelConnection } from '../../sales-channels/entities/sales-channel-connection.entity';
import { MarketplaceConnectorError } from '../core/marketplace-errors';
import { withProviderDeadline } from '../core/provider-request-budget';
import { MarketplaceListing } from './entities/marketplace-listing.entity';
import { MercadoLivreApiClient } from './mercado-livre-api.client';
import { MercadoLivreConnector } from './mercado-livre.connector';
import { MercadoLivreIntegrationService } from './mercado-livre-integration.service';
import { MercadoLivreProcessor } from './mercado-livre.processor';
import type { MercadoLivreItem } from './mercado-livre.types';

/** Someone is waiting on screen, so the item query cannot use every retry. */
const ITEM_QUERY_BUDGET_MS = 10_000;

export type ListingRefreshResult =
  { found: true; subStatus: string[] } | { found: false };

@Injectable()
export class MercadoLivreListingRefreshService {
  constructor(
    private readonly api: MercadoLivreApiClient,
    private readonly connector: MercadoLivreConnector,
    private readonly integration: MercadoLivreIntegrationService,
    private readonly processor: MercadoLivreProcessor,
  ) {}

  /** Reads the item from Mercado Livre and updates the copy kept by Omni. */
  async refresh(
    connection: SalesChannelConnection,
    listing: Pick<MarketplaceListing, 'externalItemId' | 'externalVariationId'>,
  ): Promise<ListingRefreshResult> {
    // Outside the budget: aborting a token refresh could lose the new token.
    const { accessToken } = await this.integration.validTokens(connection);
    if (!accessToken)
      throw new MarketplaceConnectorError(
        'INVALID_CREDENTIALS',
        'Access token indisponível.',
      );
    let item: MercadoLivreItem;
    try {
      item = await withProviderDeadline(Date.now() + ITEM_QUERY_BUDGET_MS, () =>
        this.api.getItem(accessToken, listing.externalItemId),
      );
    } catch (error) {
      if (
        error instanceof MarketplaceConnectorError &&
        error.code === 'RESOURCE_NOT_FOUND'
      )
        return { found: false };
      throw error;
    }
    if (String(item.seller_id) !== connection.externalAccountId)
      return { found: false };
    const products = this.connector.mapProducts(item);
    for (const product of products)
      await this.processor.upsertListing(connection, product);
    return products.some((p) => p.variationId === listing.externalVariationId)
      ? { found: true, subStatus: item.sub_status ?? [] }
      : { found: false };
  }
}
