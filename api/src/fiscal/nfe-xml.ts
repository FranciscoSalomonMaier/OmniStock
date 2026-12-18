/** Upper bound for one NF-e XML (real documents stay well below 1 MB). */
export const MAX_NFE_XML_BYTES = 2 * 1024 * 1024;

export class InvalidNfeXmlError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const tag = (name: string) =>
  new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${name}[\\s>/]`);

/**
 * Checks an authorized NF-e XML before storing it. The document is never
 * parsed by an XML engine: DTDs and entities are refused outright, and the
 * access key must match the invoice the marketplace reported, so a response
 * for another invoice (or another company) is never stored under this one.
 */
export function validateAuthorizedNfeXml(buffer: Buffer, accessKey: string) {
  if (!buffer.length) throw new InvalidNfeXmlError('XML vazio.');
  if (buffer.length > MAX_NFE_XML_BYTES)
    throw new InvalidNfeXmlError('XML excede o tamanho permitido.');
  if (!/^\d{44}$/.test(accessKey))
    throw new InvalidNfeXmlError('Chave de acesso da nota inválida.');
  const text = buffer.toString('utf8');
  if (text.includes('\uFFFD'))
    throw new InvalidNfeXmlError('XML com codificação inválida.');
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new InvalidNfeXmlError('XML com DTD ou entidades não é aceito.');
  if (!tag('nfeProc').test(text) || !tag('NFe').test(text))
    throw new InvalidNfeXmlError('O conteúdo não é uma NF-e processada.');
  if (!tag('protNFe').test(text))
    throw new InvalidNfeXmlError('O XML não traz o protocolo de autorização.');
  const ids = [...text.matchAll(/<(?:\w+:)?infNFe\b[^>]*\bId="NFe(\d{44})"/g)];
  if (ids.length !== 1 || ids[0][1] !== accessKey)
    throw new InvalidNfeXmlError(
      'A chave de acesso do XML não confere com a nota.',
    );
  const keys = [...text.matchAll(/<(?:\w+:)?chNFe>(\d{44})<\//g)];
  if (!keys.length || keys.some((k) => k[1] !== accessKey))
    throw new InvalidNfeXmlError(
      'A chave do protocolo não confere com a nota.',
    );
  return true;
}
