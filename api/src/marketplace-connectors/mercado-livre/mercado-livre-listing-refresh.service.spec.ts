import type { SalesChannelConnection } from '../../sales-channels/entities/sales-channel-connection.entity';
import { MarketplaceConnectorError } from '../core/marketplace-errors';
import { MercadoLivreListingRefreshService } from './mercado-livre-listing-refresh.service';

describe('MercadoLivreListingRefreshService', () => {
  const connection = {
    id: 'connection',
    externalAccountId: '456',
  } as SalesChannelConnection;
  const listing = { externalItemId: 'MLB1', externalVariationId: null };
  const api = { getItem: jest.fn() };
  const connector = { mapProducts: jest.fn() };
  const integration = { validTokens: jest.fn() };
  const processor = { upsertListing: jest.fn() };
  const service = new MercadoLivreListingRefreshService(
    api as never,
    connector as never,
    integration as never,
    processor as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    integration.validTokens.mockResolvedValue({ accessToken: 'token' });
    api.getItem.mockResolvedValue({
      id: 'MLB1',
      seller_id: 456,
      status: 'paused',
      sub_status: ['out_of_stock'],
    });
    connector.mapProducts.mockReturnValue([
      { externalId: 'MLB1', variationId: null },
    ]);
  });

  it('saves the item returned by the channel and reports why it is paused', async () => {
    await expect(service.refresh(connection, listing)).resolves.toEqual({
      found: true,
      subStatus: ['out_of_stock'],
    });
    expect(api.getItem).toHaveBeenCalledWith('token', 'MLB1');
    expect(processor.upsertListing).toHaveBeenCalledWith(connection, {
      externalId: 'MLB1',
      variationId: null,
    });
  });

  it('reports a variation that no longer exists in the item', async () => {
    await expect(
      service.refresh(connection, { ...listing, externalVariationId: '9' }),
    ).resolves.toEqual({ found: false });
  });

  it('does not save an item of another seller', async () => {
    api.getItem.mockResolvedValue({ id: 'MLB1', seller_id: 999 });
    await expect(service.refresh(connection, listing)).resolves.toEqual({
      found: false,
    });
    expect(processor.upsertListing).not.toHaveBeenCalled();
  });

  it('reports a removed item', async () => {
    api.getItem.mockRejectedValue(
      new MarketplaceConnectorError('RESOURCE_NOT_FOUND', 'x'),
    );
    await expect(service.refresh(connection, listing)).resolves.toEqual({
      found: false,
    });
  });

  it('propagates a channel failure without touching the saved copy', async () => {
    api.getItem.mockRejectedValue(
      new MarketplaceConnectorError('PROVIDER_TIMEOUT', 'x', true),
    );
    await expect(service.refresh(connection, listing)).rejects.toMatchObject({
      code: 'PROVIDER_TIMEOUT',
    });
    expect(processor.upsertListing).not.toHaveBeenCalled();
  });
});
