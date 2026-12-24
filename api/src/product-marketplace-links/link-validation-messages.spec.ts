import {
  listingStatusMessage,
  refreshFailureMessage,
} from './link-validation-messages';

describe('link validation messages', () => {
  it('tells a pause for lack of stock from a manual one', () => {
    expect(listingStatusMessage('paused', ['out_of_stock'])).toContain(
      'por falta de estoque',
    );
    expect(listingStatusMessage('paused', ['paused_by_seller'])).toBe(
      'Anúncio pausado no Mercado Livre. Reative por lá e valide de novo.',
    );
  });

  it('keeps an unknown status visible', () => {
    expect(listingStatusMessage('other', [])).toBe(
      'O anúncio está com status other.',
    );
  });

  it('shows how old the saved data is, in Brasília time', () => {
    const at = new Date('2026-11-04T22:29:13Z');
    expect(refreshFailureMessage('PROVIDER_TIMEOUT', at)).toMatch(
      /Tente de novo.*04\/11\/2026,? 19:29/,
    );
    expect(refreshFailureMessage('REAUTH_REQUIRED', at)).toContain(
      'reconecte a conta',
    );
  });
});
