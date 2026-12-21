import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import {
  capability,
  FiscalCapabilityMode as Mode,
  FiscalOperation as Op,
  isActionable,
} from './fiscal-provider.contracts';
import { FiscalProviderRegistry } from './fiscal-provider.registry';
import { MercadoLivreFiscalProvider } from './mercado-livre-fiscal.provider';
import type { MercadoLivreApiClient } from '../../marketplace-connectors/mercado-livre/mercado-livre-api.client';

const api = {} as MercadoLivreApiClient;

describe('fiscal providers', () => {
  const ml = new MercadoLivreFiscalProvider(api);
  const registry = new FiscalProviderRegistry(ml);
  const all = Object.values(Op);

  it('declares every operation for every logistic type', () => {
    for (const logisticType of [
      null,
      'fulfillment',
      'cross_docking',
      'self_service',
    ]) {
      const caps = ml.getCapabilities({ logisticType });
      expect(Object.keys(caps).sort()).toEqual([...all].sort());
    }
  });

  it('only offers read-only operations (invoice query, XML) as working actions', () => {
    for (const logisticType of [null, 'fulfillment', 'drop_off']) {
      const caps = ml.getCapabilities({ logisticType });
      expect(all.filter((op) => isActionable(caps[op]))).toEqual([
        Op.QUERY_INVOICE,
        Op.DOWNLOAD_XML,
      ]);
    }
  });

  it('only describes Full issuance as automatic', () => {
    expect(
      ml.getCapabilities({ logisticType: 'fulfillment' })[Op.REQUEST_ISSUANCE]
        .mode,
    ).toBe(Mode.AUTOMATIC);
    expect(
      ml.getCapabilities({ logisticType: 'cross_docking' })[Op.REQUEST_ISSUANCE]
        .mode,
    ).toBe(Mode.API);
    const unknown = ml.getCapabilities({ logisticType: null })[
      Op.REQUEST_ISSUANCE
    ];
    expect(unknown.mode).toBe(Mode.MANUAL);
    expect(unknown.guidance).toContain('painel');
  });

  it('limits XML import to the documented logistics', () => {
    for (const logisticType of [
      'drop_off',
      'xd_drop_off',
      'xd_same_day',
      'cross_docking',
    ])
      expect(ml.getCapabilities({ logisticType })[Op.IMPORT_XML].mode).toBe(
        Mode.API,
      );
    for (const logisticType of ['fulfillment', 'self_service', null])
      expect(ml.getCapabilities({ logisticType })[Op.IMPORT_XML].mode).toBe(
        Mode.UNSUPPORTED,
      );
  });

  it('keeps cancellation, correction letter and DANFE out of the API', () => {
    const caps = ml.getCapabilities({ logisticType: 'cross_docking' });
    expect(caps[Op.CANCEL_INVOICE].mode).toBe(Mode.MANUAL);
    expect(caps[Op.CORRECTION_LETTER].mode).toBe(Mode.MANUAL);
    expect(caps[Op.DOWNLOAD_DANFE].mode).toBe(Mode.UNSUPPORTED);
    for (const op of [
      Op.DOWNLOAD_DANFE,
      Op.CANCEL_INVOICE,
      Op.CORRECTION_LETTER,
    ])
      expect(caps[op].guidance).toBeTruthy();
  });

  it('falls back to an all-unsupported provider for other channels', () => {
    expect(registry.get(SalesChannelCode.MERCADO_LIVRE)).toBe(ml);
    for (const code of [SalesChannelCode.SHOPEE, null, undefined]) {
      const caps = registry
        .get(code)
        .getCapabilities({ logisticType: 'fulfillment' });
      for (const op of all) expect(caps[op].mode).toBe(Mode.UNSUPPORTED);
    }
  });

  it('rejects duplicated providers', () => {
    expect(() =>
      registry.register(new MercadoLivreFiscalProvider(api)),
    ).toThrow();
  });

  it('only lets API capabilities be implemented', () => {
    expect(() => capability(Mode.MANUAL, { implemented: true })).toThrow();
    expect(isActionable(capability(Mode.API, { implemented: true }))).toBe(
      true,
    );
  });
});
