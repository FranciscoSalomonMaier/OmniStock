import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import type { ConfigService } from '@nestjs/config';
import {
  defaultFiscalPermission,
  FISCAL_PERMISSIONS,
} from './fiscal-permissions';
import { FiscalIssuanceSwitch } from './fiscal-issuance-switch';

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
 * Guards for rules that must hold until the user approves otherwise: the
 * fiscal module only reads from the marketplace, except for one issuing call
 * that is off by default, and never cancels or corrects invoices.
 */
describe('fiscal module safety rails', () => {
  it('fiscal code only calls the known Mercado Livre client methods', () => {
    const allowed = new Set([
      'getOrderInvoice',
      'getInvoiceXml',
      'getShipment',
      'getShipmentItems',
      'getCanInvoice',
      'getInvoiceError',
      // The only write.
      'postOrderInvoice',
    ]);
    const called = new Set<string>();
    for (const file of sources('.'))
      for (const m of read(file).matchAll(/this\.api\.(\w+)\(/g))
        called.add(m[1]);
    expect([...called].filter((name) => !allowed.has(name))).toEqual([]);
    expect(called.size).toBeGreaterThan(0);
  });

  it('the Mercado Livre client has a single invoice write call', () => {
    const client = read(
      '../marketplace-connectors/mercado-livre/mercado-livre-api.client.ts',
    );
    const writes = client
      .split(/\n {2}(?=(?:async )?[a-zA-Z]+\()/)
      .filter(
        (block) =>
          /invoices|fiscal_documents|invoice_data|fiscal_information|can_invoice/.test(
            block,
          ) && /method:\s*'(POST|PUT|PATCH|DELETE)'/.test(block),
      );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^async postOrderInvoice\(/);
    expect(writes[0]).toContain('/invoices/orders`');
    // Sent once: outside the shared request, which repeats and marks
    // failures as retryable.
    expect(writes[0]).not.toMatch(/this\.(request|raw)\b|for \(|while \(/);
  });

  it('a real invoice can only be requested by the issuance service', () => {
    const callers = sources('.').filter((f) =>
      /\.requestIssuance\(/.test(read(f)),
    );
    expect(callers).toEqual(['fiscal-issuance-request.service.ts']);
    const service = read(callers[0]);
    expect(service.match(/\.requestIssuance\(/g)).toHaveLength(1);
    // Checked before anything else and again when the request is registered.
    expect(service.match(/this\.assertOn\(/g)).toHaveLength(2);
    // Only a person, through the controller, reaches it: no job or schedule.
    expect(
      sources('.').filter((f) =>
        /import \{[^}]*FiscalIssuanceRequestService/.test(read(f)),
      ),
    ).toEqual(['fiscal-documents.controller.ts', 'fiscal.module.ts']);
  });

  it('issuing is off by default, in the server and in each account', () => {
    expect(read('../config/env.validation.ts')).toMatch(
      /FISCAL_ISSUANCE_ENABLED: Joi\.boolean\(\)\.default\(false\)/,
    );
    expect(
      read('../database/migrations/1800000001600-CreateFiscalIssuance.ts'),
    ).toContain('issuance_enabled boolean NOT NULL DEFAULT false');
    for (const [value, on] of [
      [undefined, false],
      [false, false],
      ['true', false],
      [true, true],
    ] as const)
      expect(
        new FiscalIssuanceSwitch({
          get: () => value,
        } as unknown as ConfigService).on,
      ).toBe(on);
  });

  it('only administrators may issue by default', () => {
    const p = 'fiscal.documents.issue';
    expect(FISCAL_PERMISSIONS).toContain(p);
    expect(defaultFiscalPermission('ADMIN', p)).toBe(true);
    for (const role of ['MANAGER', 'BILLING', 'VIEWER', 'STOCKIST', 'SUPPORT'])
      expect(defaultFiscalPermission(role, p)).toBe(false);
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
