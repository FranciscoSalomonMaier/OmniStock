import { ConfigService } from '@nestjs/config';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import { MarketplaceConnectorError } from '../core/marketplace-errors';
import type { ConnectorContext } from '../core/marketplace-types';
import { MercadoLivreApiClient } from './mercado-livre-api.client';
import { MercadoLivreConnector } from './mercado-livre.connector';
import { resolveMercadoLivreOrderDates } from './mercado-livre-order-date';
import type { MercadoLivreOrder } from './mercado-livre.types';

const fixture = (): MercadoLivreOrder => ({
  id: 2000019767352622,
  pack_id: 2000016251055945,
  status: 'paid',
  date_created: '2026-11-25T08:08:06.000-04:00',
  last_updated: '2026-11-25T08:09:41.000-04:00',
  total_amount: 40,
  currency_id: 'BRL',
  seller: { id: 604560266 },
  payments: [{ status: 'approved' }],
  order_items: [
    {
      item: { id: 'MLB5199879537', title: 'Produto', seller_sku: '0110' },
      quantity: 4,
      unit_price: 10,
      currency_id: 'BRL',
    },
  ],
});
const context: ConnectorContext = {
  companyId: 'company',
  connectionId: 'connection',
  channelCode: SalesChannelCode.MERCADO_LIVRE,
  externalAccountId: '604560266',
  correlationId: 'correlation',
  operationId: 'operation',
  locale: 'pt-BR',
  credentials: { accessToken: 'private-token' },
  metadata: {},
};

describe('datas de pedidos do Mercado Livre', () => {
  it('aceita date_last_updated da busca', () => {
    const order = fixture();
    delete order.last_updated;
    order.date_last_updated = '2026-11-25T12:09:42+00:00';
    expect(
      resolveMercadoLivreOrderDates(
        order,
        'connection',
      ).updatedAt.toISOString(),
    ).toBe('2026-11-25T12:09:42.000Z');
  });
  it('aceita last_updated do GET individual', () => {
    expect(
      resolveMercadoLivreOrderDates(
        fixture(),
        'connection',
      ).updatedAt.toISOString(),
    ).toBe('2026-11-25T12:09:41.000Z');
  });
  it('prefere date_last_updated quando ambas são válidas', () => {
    const order = fixture();
    order.date_last_updated = '2026-11-25T12:10:00Z';
    expect(
      resolveMercadoLivreOrderDates(order, 'connection').updatedAtField,
    ).toBe('date_last_updated');
  });
  it('recorre a last_updated quando date_last_updated é inválida', () => {
    const order = fixture();
    order.date_last_updated = 'invalid';
    expect(
      resolveMercadoLivreOrderDates(order, 'connection').updatedAtField,
    ).toBe('last_updated');
  });
  it('recorre a date_created quando ambas as atualizações estão ausentes', () => {
    const order = fixture();
    delete order.last_updated;
    expect(
      resolveMercadoLivreOrderDates(order, 'connection').updatedAtField,
    ).toBe('date_created');
  });
  it('rejeita todas as datas inválidas com contexto técnico, sem payload', () => {
    const order = fixture();
    order.date_created = 'invalid';
    order.last_updated = 'invalid';
    expect(() => resolveMercadoLivreOrderDates(order, 'connection')).toThrow(
      MarketplaceConnectorError,
    );
    try {
      resolveMercadoLivreOrderDates(order, 'connection');
    } catch (error) {
      expect(String(error)).toContain('date_created');
      expect(String(error)).toContain('externalOrderId=2000019767352622');
      expect(String(error)).not.toContain('private-token');
    }
  });
  it('mapeia a resposta real sanitizada e preserva order.id e pack_id separadamente', async () => {
    const api = {
      getOrder: jest.fn().mockResolvedValue(fixture()),
      searchOrders: jest.fn().mockResolvedValue({
        results: [fixture()],
        paging: { total: 1, offset: 0, limit: 50 },
      }),
    };
    const connector = new MercadoLivreConnector(
      new ConfigService({ MERCADO_LIVRE_CONNECTOR_ENABLED: true }),
      api as unknown as MercadoLivreApiClient,
    );
    const direct = await connector.getOrder({
      context,
      externalOrderId: '2000019767352622',
    });
    const search = await connector.importOrders({
      context,
      cursor: null,
      updatedSince: null,
      status: null,
      pageSize: 50,
    });
    expect(direct.externalId).toBe('2000019767352622');
    expect(direct.metadata.marketplacePackId).toBe('2000016251055945');
    expect(direct.updatedAt.toISOString()).toBe('2026-11-25T12:09:41.000Z');
    expect(direct.items).toEqual([
      expect.objectContaining({ externalSku: '0110', quantity: 4 }),
    ]);
    expect(search.items[0].externalId).toBe(direct.externalId);
    expect(api.searchOrders).toHaveBeenCalledWith(
      'private-token',
      '604560266',
      0,
      50,
      null,
    );
  });
});
