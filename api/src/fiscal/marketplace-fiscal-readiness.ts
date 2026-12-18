import type { FiscalValidationIssue } from './fiscal.contracts';

export interface MarketplaceProductFiscalInput {
  isKit: boolean;
  barcode: string | null;
  weight: string | null;
  /** Default establishment regime, null when there is none. */
  taxRegime: string | null;
  profile: {
    ncm: string | null;
    origin: string | null;
    csosn: string | null;
    accountantReviewStatus: string;
  } | null;
}

const CSOSN_REGIMES = ['SIMPLES_NACIONAL', 'MEI'];
const NORMAL_REGIMES = ['NORMAL_REGIME', 'SIMPLES_NACIONAL_EXCESS_SUBLIMIT'];

/**
 * Data the Mercado Livre Faturador asks per SKU (envio-dos-dados-fiscais):
 * NCM, origin, CSOSN for Simples Nacional, tax rule for Regime Normal, EAN
 * and weights. Only flags gaps; it never picks a tax code.
 */
export function mercadoLivreProductIssues(
  input: MarketplaceProductFiscalInput,
) {
  const errors: FiscalValidationIssue[] = [];
  const warnings: FiscalValidationIssue[] = [];
  const add = (
    list: FiscalValidationIssue[],
    code: string,
    message: string,
    field?: string,
  ) => list.push({ category: 'MARKETPLACE_FISCAL_DATA', code, message, field });
  if (input.isKit)
    add(
      warnings,
      'KIT_OWN_CLASSIFICATION',
      'Kit: precisa de classificação fiscal própria (tipo bundle no Mercado Livre) e não herda a dos componentes. Confirme com o contador.',
    );
  const p = input.profile;
  if (!p) {
    add(errors, 'NO_PROFILE', 'Sem perfil fiscal vigente.');
  } else {
    if (!p.ncm || !/^\d{8}$/.test(p.ncm))
      add(errors, 'NCM', 'NCM ausente ou sem 8 dígitos.', 'ncm');
    if (!p.origin)
      add(errors, 'ORIGIN', 'Origem da mercadoria ausente.', 'origin');
    if (input.taxRegime && CSOSN_REGIMES.includes(input.taxRegime) && !p.csosn)
      add(
        errors,
        'CSOSN',
        'CSOSN ausente (exigido no Simples Nacional).',
        'csosn',
      );
    if (p.accountantReviewStatus !== 'APPROVED')
      add(warnings, 'NOT_APPROVED', 'Perfil fiscal sem aprovação do contador.');
  }
  if (!input.taxRegime)
    add(
      warnings,
      'NO_REGIME',
      'Defina o estabelecimento padrão para saber se o CSOSN é exigido.',
    );
  else if (NORMAL_REGIMES.includes(input.taxRegime))
    add(
      warnings,
      'TAX_RULE_AT_MARKETPLACE',
      'No Regime Normal o Mercado Livre exige uma regra tributária cadastrada lá e vinculada ao SKU.',
    );
  if (!input.barcode)
    add(warnings, 'EAN', 'EAN/GTIN não informado.', 'barcode');
  if (!input.weight || Number(input.weight) <= 0)
    add(warnings, 'WEIGHT', 'Peso não informado.', 'weight');
  return { complete: !errors.length, errors, warnings };
}
