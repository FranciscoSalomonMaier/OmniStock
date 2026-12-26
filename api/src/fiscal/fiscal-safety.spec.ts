import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  defaultFiscalPermission,
  FISCAL_PERMISSIONS,
} from './fiscal-permissions';

const read = (path: string) => readFileSync(join(__dirname, path), 'utf8');
const sources = (dir: string): string[] =>
  readdirSync(join(__dirname, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts')
        ? [join(dir, e.name)]
        : [],
  );

/**
 * Guards for rules that must hold until the user approves otherwise:
 * the fiscal module only reads from the marketplace and never issues,
 * cancels or corrects invoices.
 */
describe('fiscal module safety rails', () => {
  it('fiscal code only calls read-only Mercado Livre client methods', () => {
    const allowed = new Set([
      'getOrderInvoice',
      'getInvoiceXml',
      'getShipment',
      'getShipmentItems',
      'getCanInvoice',
    ]);
    const called = new Set<string>();
    for (const file of sources('.'))
      for (const m of read(file).matchAll(/this\.api\.(\w+)\(/g))
        called.add(m[1]);
    expect([...called].filter((name) => !allowed.has(name))).toEqual([]);
    expect(called.size).toBeGreaterThan(0);
  });

  it('the Mercado Livre client has no invoice write call', () => {
    const client = read(
      '../marketplace-connectors/mercado-livre/mercado-livre-api.client.ts',
    );
    for (const block of client.split(/\n {2}(?=[a-zA-Z]+\()/))
      if (
        /invoices|fiscal_documents|invoice_data|fiscal_information|can_invoice/.test(
          block,
        )
      )
        expect(block).not.toMatch(/method:\s*'(POST|PUT|PATCH|DELETE)'/);
  });

  it('no fiscal capability other than reads is implemented', () => {
    const provider = read('providers/mercado-livre-fiscal.provider.ts');
    const implemented = [
      ...provider.matchAll(
        /\[Op\.(\w+)\]:\s*capability\([^)]*implemented:\s*true/gs,
      ),
    ].map((m) => m[1]);
    expect(implemented.sort()).toEqual(['DOWNLOAD_XML', 'QUERY_INVOICE']);
  });

  it('fiscal logs never print invoice content, keys or tokens', () => {
    for (const file of sources('.')) {
      const text = read(file);
      for (const m of text.matchAll(/this\.log\.\w+\(([\s\S]*?)\);/g)) {
        const code = m[1].replace(/'[^']*'/g, "''");
        expect(code).not.toMatch(
          /accessKey|invoiceNumber|\bxml\b|token|cpf|cnpj|buyer|customer/i,
        );
      }
    }
  });

  it('XML download is not granted to read-only roles by default', () => {
    const p = 'fiscal.documents.download_xml';
    expect(FISCAL_PERMISSIONS).toContain(p);
    expect(defaultFiscalPermission('ADMIN', p)).toBe(true);
    expect(defaultFiscalPermission('MANAGER', p)).toBe(true);
    expect(defaultFiscalPermission('BILLING', p)).toBe(true);
    for (const role of ['VIEWER', 'STOCKIST', 'SUPPORT'])
      expect(defaultFiscalPermission(role, p)).toBe(false);
    expect(defaultFiscalPermission('VIEWER', 'fiscal.documents.sync')).toBe(
      false,
    );
  });
});
