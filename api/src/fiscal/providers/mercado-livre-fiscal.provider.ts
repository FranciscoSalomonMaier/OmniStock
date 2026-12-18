import { Injectable } from '@nestjs/common';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import {
  capability,
  FiscalCapabilities,
  FiscalCapabilityContext,
  FiscalCapabilityMode as Mode,
  FiscalOperation as Op,
  FiscalProvider,
} from './fiscal-provider.contracts';

const DOCS = 'https://developers.mercadolivre.com.br/pt_br';
const REF = {
  issuing: `${DOCS}/api-fiscal-faturamento-de-venda`,
  query: `${DOCS}/obtendo-nota-fiscal`,
  fiscalData: `${DOCS}/envio-dos-dados-fiscais`,
  importXml: `${DOCS}/importar-nota-fiscal`,
};
export const ML_FULFILLMENT = 'fulfillment';
/** Logistics where a seller may import an externally issued NF-e XML. */
export const ML_XML_IMPORT_LOGISTICS: readonly string[] = [
  'drop_off',
  'xd_drop_off',
  'xd_same_day',
  'cross_docking',
];
const PANEL = 'no painel do Mercado Livre (Faturamento > Notas fiscais)';

/**
 * Mercado Livre Faturador, as documented on 2026-12-18. Capabilities only:
 * nothing here calls the marketplace. Write operations (issuing, fiscal data
 * of listings, XML import) stay not implemented until explicitly approved.
 */
@Injectable()
export class MercadoLivreFiscalProvider implements FiscalProvider {
  readonly channelCode = SalesChannelCode.MERCADO_LIVRE;
  readonly name = 'MERCADO_LIVRE_FATURADOR';

  getCapabilities({ logisticType }: FiscalCapabilityContext) {
    const full = logisticType === ML_FULFILLMENT;
    const caps: FiscalCapabilities = {
      [Op.QUERY_INVOICE]: capability(Mode.API, { reference: REF.query }),
      [Op.DOWNLOAD_XML]: capability(Mode.API, { reference: REF.query }),
      [Op.DOWNLOAD_DANFE]: capability(Mode.UNSUPPORTED, {
        guidance: `A API não documenta o download do DANFE. Baixe o DANFE ${PANEL}.`,
        reference: REF.query,
      }),
      [Op.PREPARE_FISCAL_DATA]: capability(Mode.API, {
        guidance: `Os dados fiscais dos anúncios são cadastrados ${PANEL} até o Omni enviar esses dados.`,
        reference: REF.fiscalData,
      }),
      [Op.REQUEST_ISSUANCE]: this.issuance(logisticType),
      [Op.IMPORT_XML]: ML_XML_IMPORT_LOGISTICS.includes(logisticType ?? '')
        ? capability(Mode.API, {
            guidance: `Para nota emitida fora do Mercado Livre, importe o XML ${PANEL}.`,
            reference: REF.importXml,
          })
        : capability(Mode.UNSUPPORTED, {
            guidance: full
              ? 'No Full a nota é emitida pelo faturador do Mercado Livre.'
              : 'A importação de XML não está disponível para esta logística.',
            reference: REF.importXml,
          }),
      [Op.CANCEL_INVOICE]: capability(Mode.MANUAL, {
        guidance: `Cancele a nota ${PANEL}.`,
      }),
      [Op.CORRECTION_LETTER]: capability(Mode.MANUAL, {
        guidance: `Emita a carta de correção ${PANEL}.`,
      }),
    };
    return caps;
  }

  private issuance(logisticType: string | null) {
    if (logisticType === ML_FULFILLMENT)
      return capability(Mode.AUTOMATIC, {
        guidance:
          'No Full o Mercado Livre emite a nota automaticamente quando o faturador está habilitado.',
        reference: REF.issuing,
      });
    if (!logisticType)
      return capability(Mode.MANUAL, {
        guidance: `Logística do envio desconhecida. Verifique e emita a nota ${PANEL}.`,
        reference: REF.issuing,
      });
    return capability(Mode.API, {
      guidance: `Emita a nota ${PANEL}.`,
      reference: REF.issuing,
    });
  }
}
