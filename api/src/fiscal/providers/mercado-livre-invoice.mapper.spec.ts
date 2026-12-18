import { FiscalStatus } from '../../orders/enums/order.enums';
import { canMoveFiscalStatus } from '../fiscal-documents.service';
import {
  mapMercadoLivreInvoice,
  sanitizeProviderText,
} from './mercado-livre-invoice.mapper';

const key = '1'.repeat(44);
describe('mapMercadoLivreInvoice', () => {
  it('maps an authorized sale with key, protocol and dates', () => {
    const r = mapMercadoLivreInvoice({
      id: 1704629,
      status: 'authorized',
      invoice_number: 28790,
      invoice_series: '813',
      issued_date: '2025-09-19T21:10:49.677Z',
      attributes: {
        invoice_key: key,
        protocol: '1',
        authorization_date: '2025-09-19T21:11:00Z',
        xml_location: '/xml/1',
      },
      fiscal_data: { transaction_type: 'SALE' },
    });
    expect(r).toMatchObject({
      externalId: '1704629',
      status: FiscalStatus.AUTHORIZED,
      number: '28790',
      series: '813',
      accessKey: key,
      transactionType: 'sale',
      xmlAvailable: true,
    });
    expect(r.authorizedAt?.toISOString()).toBe('2025-09-19T21:11:00.000Z');
  });
  it('never treats an authorized status without a valid key as authorized', () => {
    expect(mapMercadoLivreInvoice({ id: 1, status: 'authorized' }).status).toBe(
      FiscalStatus.PROCESSING,
    );
  });
  it('keeps unknown statuses as processing with the raw value', () => {
    const r = mapMercadoLivreInvoice({ id: 1, status: 'Contingency' });
    expect(r.status).toBe(FiscalStatus.PROCESSING);
    expect(r.externalStatus).toBe('contingency');
  });
  it('maps rejection and cancellation', () => {
    expect(mapMercadoLivreInvoice({ id: 1, status: 'rejected' }).status).toBe(
      FiscalStatus.REJECTED,
    );
    expect(mapMercadoLivreInvoice({ id: 1, status: 'cancelled' }).status).toBe(
      FiscalStatus.CANCELED,
    );
  });
  it('reads the SEFAZ environment, unknown when absent', () => {
    const env = (environment_type?: string | null) =>
      mapMercadoLivreInvoice({ id: 1, attributes: { environment_type } })
        .environment;
    expect(env('homologation')).toBe('HOMOLOGATION');
    expect(env('production')).toBe('PRODUCTION');
    expect(env(null)).toBe('UNKNOWN');
    expect(env('other')).toBe('UNKNOWN');
  });
  it('requires an id', () => {
    expect(() => mapMercadoLivreInvoice({ status: 'authorized' })).toThrow();
  });
  it('removes documents and tokens from provider text', () => {
    const t = sanitizeProviderText(
      'CPF 123.456.789-01 CNPJ 11222333000181 token APP_USR-1-abc',
    );
    expect(t).not.toMatch(/\d{11}|456|APP_USR/);
  });
});

describe('canMoveFiscalStatus', () => {
  const S = FiscalStatus;
  it('only lets an authorized invoice become canceled', () => {
    expect(canMoveFiscalStatus(S.AUTHORIZED, S.CANCELED)).toBe(true);
    for (const next of [S.PROCESSING, S.REJECTED, S.WAITING_MARKETPLACE])
      expect(canMoveFiscalStatus(S.AUTHORIZED, next)).toBe(false);
  });
  it('treats canceled as final', () => {
    expect(canMoveFiscalStatus(S.CANCELED, S.AUTHORIZED)).toBe(false);
  });
  it('lets a rejected invoice be authorized after correction', () => {
    expect(canMoveFiscalStatus(S.REJECTED, S.AUTHORIZED)).toBe(true);
  });
});
