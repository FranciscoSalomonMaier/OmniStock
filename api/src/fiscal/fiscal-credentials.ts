import { Injectable } from '@nestjs/common';
import { MarketplaceConnectorError } from '../marketplace-connectors/core/marketplace-errors';
import { MercadoLivreIntegrationService } from '../marketplace-connectors/mercado-livre/mercado-livre-integration.service';
import type { SalesChannelConnection } from '../sales-channels/entities/sales-channel-connection.entity';

/** Valid access token of a connection, refreshing it when needed. */
export abstract class FiscalCredentials {
  abstract accessToken(connection: SalesChannelConnection): Promise<string>;
}

@Injectable()
export class MarketplaceFiscalCredentials extends FiscalCredentials {
  constructor(private readonly mercadoLivre: MercadoLivreIntegrationService) {
    super();
  }
  async accessToken(connection: SalesChannelConnection) {
    const { accessToken } = await this.mercadoLivre.validTokens(connection);
    if (!accessToken)
      throw new MarketplaceConnectorError(
        'INVALID_CREDENTIALS',
        'Access token indisponível.',
      );
    return accessToken;
  }
}
