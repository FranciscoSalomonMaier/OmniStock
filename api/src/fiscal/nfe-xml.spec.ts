import { InvalidNfeXmlError, validateAuthorizedNfeXml } from './nfe-xml';

const KEY = '35261200000000000000550010000001011000000010';
export const sampleNfeXml = (key = KEY, protKey = key, tpAmb = '1') =>
  Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00"><ide><tpAmb>${tpAmb}</tpAmb><nNF>101</nNF></ide></infNFe></NFe><protNFe versao="4.00"><infProt><tpAmb>${tpAmb}</tpAmb><chNFe>${protKey}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`,
  );

describe('validateAuthorizedNfeXml', () => {
  const reason = (xml: Buffer, key = KEY) => {
    try {
      validateAuthorizedNfeXml(xml, key);
      return null;
    } catch (e) {
      return e instanceof InvalidNfeXmlError ? e.reason : 'other';
    }
  };
  it('accepts an authorized NF-e with the expected key', () => {
    expect(validateAuthorizedNfeXml(sampleNfeXml(), KEY)).toEqual({
      environment: 'PRODUCTION',
    });
  });
  it('reports homologation and rejects missing or mixed environments', () => {
    expect(validateAuthorizedNfeXml(sampleNfeXml(KEY, KEY, '2'), KEY)).toEqual({
      environment: 'HOMOLOGATION',
    });
    expect(
      reason(
        Buffer.from(
          sampleNfeXml()
            .toString()
            .replace(/<tpAmb>1<\/tpAmb>/g, ''),
        ),
      ),
    ).toMatch(/tpAmb/);
    expect(
      reason(
        Buffer.from(
          sampleNfeXml()
            .toString()
            .replace('<tpAmb>1</tpAmb>', '<tpAmb>2</tpAmb>'),
        ),
      ),
    ).toMatch(/tpAmb/);
  });
  it('rejects a document of another invoice', () => {
    expect(reason(sampleNfeXml(), '1'.repeat(44))).toMatch(/não confere/);
  });
  it('rejects a protocol of another key', () => {
    expect(reason(sampleNfeXml(KEY, '2'.repeat(44)))).toMatch(/protocolo/);
  });
  it('rejects DTDs and entities', () => {
    const xml = Buffer.from(
      '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>' +
        sampleNfeXml().toString(),
    );
    expect(reason(xml)).toMatch(/DTD/);
  });
  it('rejects content that is not a processed NF-e', () => {
    expect(reason(Buffer.from('<html>erro</html>'))).toMatch(/NF-e/);
    expect(reason(Buffer.alloc(0))).toMatch(/vazio/);
    expect(
      reason(
        Buffer.from(
          sampleNfeXml()
            .toString()
            .replace(/<protNFe.*<\/protNFe>/, ''),
        ),
      ),
    ).toMatch(/protocolo de autorização/);
  });
  it('rejects oversized and badly encoded content', () => {
    expect(reason(Buffer.alloc(2 * 1024 * 1024 + 1, 32))).toMatch(/tamanho/);
    expect(
      reason(Buffer.concat([sampleNfeXml(), Buffer.from([0xff])])),
    ).toMatch(/codificação/);
  });
});
