import {
  capability,
  FiscalCapabilities,
  FiscalCapabilityMode,
  FiscalOperation,
  FiscalProvider,
} from './fiscal-provider.contracts';

/** Fallback for channels without a documented fiscal integration. */
export class UnsupportedFiscalProvider implements FiscalProvider {
  readonly channelCode = null;
  readonly name = 'UNSUPPORTED';
  getCapabilities(): FiscalCapabilities {
    const none = capability(FiscalCapabilityMode.UNSUPPORTED, {
      guidance:
        'Este canal ainda não tem integração fiscal no Omni. Consulte o faturamento no painel do canal.',
    });
    return Object.fromEntries(
      Object.values(FiscalOperation).map((operation) => [operation, none]),
    ) as FiscalCapabilities;
  }
}
