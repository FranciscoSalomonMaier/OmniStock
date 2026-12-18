import { mercadoLivreProductIssues } from './marketplace-fiscal-readiness';

const profile = {
  ncm: '85131010',
  origin: '0',
  csosn: null,
  accountantReviewStatus: 'APPROVED',
};
const base = {
  isKit: false,
  barcode: '7890000000001',
  weight: '0.500',
  taxRegime: 'NORMAL_REGIME',
  profile,
};
const codes = (r: ReturnType<typeof mercadoLivreProductIssues>) => ({
  errors: r.errors.map((e) => e.code),
  warnings: r.warnings.map((w) => w.code),
});

describe('mercadoLivreProductIssues', () => {
  it('does not require CSOSN in Regime Normal but points to the marketplace tax rule', () => {
    const r = mercadoLivreProductIssues(base);
    expect(r.complete).toBe(true);
    expect(codes(r).warnings).toEqual(['TAX_RULE_AT_MARKETPLACE']);
  });
  it('requires CSOSN in Simples Nacional and MEI', () => {
    for (const taxRegime of ['SIMPLES_NACIONAL', 'MEI'])
      expect(
        codes(mercadoLivreProductIssues({ ...base, taxRegime })).errors,
      ).toEqual(['CSOSN']);
  });
  it('warns when the regime is unknown instead of guessing', () => {
    const r = mercadoLivreProductIssues({ ...base, taxRegime: null });
    expect(r.complete).toBe(true);
    expect(codes(r).warnings).toContain('NO_REGIME');
  });
  it('flags missing EAN, weight and accountant approval as warnings', () => {
    const r = mercadoLivreProductIssues({
      ...base,
      barcode: null,
      weight: '0',
      profile: { ...profile, accountantReviewStatus: 'NOT_REVIEWED' },
    });
    expect(r.complete).toBe(true);
    expect(codes(r).warnings).toEqual(
      expect.arrayContaining(['EAN', 'WEIGHT', 'NOT_APPROVED']),
    );
  });
  it('never treats a kit as inheriting its components classification', () => {
    const r = mercadoLivreProductIssues({
      ...base,
      isKit: true,
      profile: null,
    });
    expect(codes(r)).toEqual(
      expect.objectContaining({ errors: ['NO_PROFILE'] }),
    );
    expect(codes(r).warnings).toContain('KIT_OWN_CLASSIFICATION');
  });
});
