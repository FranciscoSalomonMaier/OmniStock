import { ChannelInvoicingStatus } from './entities/fiscal-channel-setting.entity';
import { effectiveInvoicingStatus } from './fiscal-invoicing-default';
import { MercadoLivreFiscalProvider } from './providers/mercado-livre-fiscal.provider';
import { UnsupportedFiscalProvider } from './providers/unsupported-fiscal.provider';

describe('effectiveInvoicingStatus', () => {
  const ml = new MercadoLivreFiscalProvider({} as never);
  const none = new UnsupportedFiscalProvider();

  it('turns the lookup on by default where invoice query is implemented', () => {
    expect(effectiveInvoicingStatus(ml, undefined)).toEqual({
      status: ChannelInvoicingStatus.ENABLED,
      source: 'DEFAULT',
    });
    expect(
      effectiveInvoicingStatus(ml, ChannelInvoicingStatus.UNKNOWN),
    ).toEqual({ status: ChannelInvoicingStatus.ENABLED, source: 'DEFAULT' });
  });
  it('keeps the seller choice when declared', () => {
    expect(
      effectiveInvoicingStatus(ml, ChannelInvoicingStatus.NOT_ENABLED),
    ).toEqual({
      status: ChannelInvoicingStatus.NOT_ENABLED,
      source: 'DECLARED',
    });
  });
  it('leaves channels without invoice lookup unknown', () => {
    expect(effectiveInvoicingStatus(none, null)).toEqual({
      status: ChannelInvoicingStatus.UNKNOWN,
      source: 'DEFAULT',
    });
  });
});
