import { Injectable } from '@nestjs/common';
import { MercadoLivreApiClient } from '../../marketplace-connectors/mercado-livre/mercado-livre-api.client';
import { MarketplaceConnectorError } from '../../marketplace-connectors/core/marketplace-errors';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import {
  capability,
  FiscalCapabilities,
  FiscalCapabilityContext,
  FiscalCapabilityMode as Mode,
  FiscalOperation as Op,
  InvoiceQueryInput,
  InvoiceQueryProvider,
  IssuanceCheckProvider,
  XmlDownloadInput,
  XmlDownloadProvider,
} from './fiscal-provider.contracts';
import { mercadoLivreShipmentRelease } from './mercado-livre-shipment-release';
import { mapMercadoLivreInvoice } from './mercado-livre-invoice.mapper';
import { MAX_NFE_XML_BYTES } from '../nfe-xml';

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
 * Mercado Livre Faturador, as documented on 2026-12-18. Only read operations
 * are implemented (invoice query and authorized XML download). Write operations (issuing, fiscal data of listings, XML
 * import) stay not implemented until explicitly approved.
 */
@Injectable()
export class MercadoLivreFiscalProvider
  implements InvoiceQueryProvider, XmlDownloadProvider, IssuanceCheckProvider
{
  readonly channelCode = SalesChannelCode.MERCADO_LIVRE;
  readonly name = 'MERCADO_LIVRE_FATURADOR';
  constructor(private readonly api: MercadoLivreApiClient) {}

  /** GET only. A 404 means the marketplace has no invoice for the order yet. */
  async queryOrderInvoice(input: InvoiceQueryInput) {
    try {
      const invoice = await this.api.getOrderInvoice(
        input.accessToken,
        input.accountId,
        input.externalOrderId,
      );
      return mapMercadoLivreInvoice(invoice);
    } catch (error) {
      if (
        error instanceof MarketplaceConnectorError &&
        error.code === 'RESOURCE_NOT_FOUND'
      )
        return null;
      if (error instanceof MarketplaceConnectorError) throw error;
      throw new MarketplaceConnectorError(
        'INVALID_PROVIDER_RESPONSE',
        'O Mercado Livre retornou uma nota fiscal em formato inesperado.',
      );
    }
  }

  /** GET only. A 404 means the XML is not (yet) available. */
  async downloadAuthorizedXml(input: XmlDownloadInput) {
    try {
      return await this.api.getInvoiceXml(
        input.accessToken,
        input.accountId,
        input.externalInvoiceId,
        MAX_NFE_XML_BYTES,
      );
    } catch (error) {
      if (
        error instanceof MarketplaceConnectorError &&
        error.code === 'RESOURCE_NOT_FOUND'
      )
        return null;
      throw error;
    }
  }

  /** GET only. Each seller only sees its own orders of the shipment. */
  async shipmentOrders(
    input: Parameters<IssuanceCheckProvider['shipmentOrders']>[0],
  ) {
    const items = await this.api.getShipmentItems(
      input.accessToken,
      input.externalShipmentId,
    );
    return [
      ...new Set(
        items
          .filter((i) => String(i.sender_id ?? i.seller_id) === input.accountId)
          .map((i) => String(i.order_id)),
      ),
    ];
  }

  /** GET only. The invoice option appears once the shipment is released. */
  async shipmentRelease(
    input: Parameters<IssuanceCheckProvider['shipmentRelease']>[0],
  ) {
    return mercadoLivreShipmentRelease(
      await this.api.getShipment(input.accessToken, input.externalShipmentId),
    );
  }

  /** GET only (envio-dos-dados-fiscais, can_invoice). */
  async canInvoiceListing(
    input: Parameters<IssuanceCheckProvider['canInvoiceListing']>[0],
  ) {
    const { status } = await this.api.getCanInvoice(
      input.accessToken,
      input.externalItemId,
      input.externalVariationId,
    );
    if (typeof status !== 'boolean')
      throw new MarketplaceConnectorError(
        'INVALID_PROVIDER_RESPONSE',
        'O Mercado Livre não informou se o anúncio pode ser faturado.',
      );
    return status;
  }

  getCapabilities({ logisticType }: FiscalCapabilityContext) {
    const full = logisticType === ML_FULFILLMENT;
    const caps: FiscalCapabilities = {
      [Op.QUERY_INVOICE]: capability(Mode.API, {
        implemented: true,
        reference: REF.query,
      }),
      [Op.DOWNLOAD_XML]: capability(Mode.API, {
        implemented: true,
        reference: REF.query,
      }),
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
