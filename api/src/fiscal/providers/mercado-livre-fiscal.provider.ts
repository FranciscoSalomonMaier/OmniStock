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
  IssuanceAnswer,
  IssuanceCheckProvider,
  IssuanceProvider,
  XmlDownloadInput,
  XmlDownloadProvider,
} from './fiscal-provider.contracts';
import { mercadoLivreShipmentRelease } from './mercado-livre-shipment-release';
import {
  mapMercadoLivreInvoice,
  sanitizeProviderText,
} from './mercado-livre-invoice.mapper';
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
 * Mercado Livre Faturador. Reads: invoice query, authorized XML and the checks
 * before issuing. The only write is `requestIssuance`, which stays off until
 * both switches are on (see FiscalIssuanceRequestService). Fiscal data of
 * listings, XML import, cancellation and correction are not implemented.
 */
@Injectable()
export class MercadoLivreFiscalProvider
  implements
    InvoiceQueryProvider,
    XmlDownloadProvider,
    IssuanceCheckProvider,
    IssuanceProvider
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

  /**
   * Issues a REAL invoice (api-fiscal-faturamento-de-venda). One POST, never
   * repeated. Only an answer that rules the invoice out is REFUSED; timeouts,
   * dropped connections, 5xx, 409 and unreadable answers are UNCERTAIN.
   */
  async requestIssuance(
    input: Parameters<IssuanceProvider['requestIssuance']>[0],
  ): Promise<IssuanceAnswer> {
    const ids = input.externalOrderIds.map(Number);
    if (
      !ids.length ||
      ids.some(
        (id, i) =>
          !Number.isSafeInteger(id) || String(id) !== input.externalOrderIds[i],
      )
    )
      return {
        outcome: 'REFUSED',
        code: 'INVALID_ORDER_ID',
        message: 'Número de pedido inválido. Nada foi enviado.',
      };
    let answer: Awaited<ReturnType<MercadoLivreApiClient['postOrderInvoice']>>;
    try {
      answer = await this.api.postOrderInvoice(
        input.accessToken,
        input.accountId,
        ids,
      );
    } catch {
      return {
        outcome: 'UNCERTAIN',
        code: 'NO_ANSWER',
        message: 'O Mercado Livre não respondeu ao pedido de emissão.',
      };
    }
    const { status, body } = answer;
    const ok = status >= 200 && status < 300;
    if (ok && body?.id != null)
      try {
        return { outcome: 'INVOICE', invoice: mapMercadoLivreInvoice(body) };
      } catch {
        // Falls through: an unreadable success is not a refusal.
      }
    const errorCode = sanitizeProviderText(body?.error_code, 40);
    const said = sanitizeProviderText(body?.message, 300);
    const refused =
      body?.id == null &&
      (ok ? !!errorCode : [400, 401, 403, 404, 422, 429].includes(status));
    if (!refused)
      return {
        outcome: 'UNCERTAIN',
        code: errorCode || `HTTP_${status}`,
        message:
          said || `O Mercado Livre deu uma resposta inesperada (${status}).`,
      };
    const known: Record<number, string> = {
      401: 'A conta do Mercado Livre precisa ser reconectada. Nenhuma nota foi criada.',
      403: 'O aplicativo do Omni não tem permissão para emitir notas nesta conta. Nenhuma nota foi criada.',
      429: 'O Mercado Livre está limitando os pedidos agora. Nenhuma nota foi criada; tente em alguns minutos.',
    };
    return {
      outcome: 'REFUSED',
      code: errorCode || `HTTP_${status}`,
      message:
        known[status] ??
        ((await this.issuanceErrorText(input.accessToken, errorCode)) ||
          said ||
          'O Mercado Livre recusou a emissão, sem informar o motivo.'),
    };
  }

  /** GET only: the marketplace's own explanation of an issuance error. */
  private async issuanceErrorText(token: string, code: string) {
    if (!/^[\w-]{1,20}$/.test(code)) return '';
    try {
      const e = await this.api.getInvoiceError(token, code);
      return sanitizeProviderText(e.display_message, 300);
    } catch {
      return '';
    }
  }

  getCapabilities({ logisticType, issuanceEnabled }: FiscalCapabilityContext) {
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
      [Op.REQUEST_ISSUANCE]: this.issuance(
        logisticType,
        issuanceEnabled ?? false,
      ),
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

  private issuance(logisticType: string | null, enabled: boolean) {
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
      implemented: enabled,
      guidance: enabled
        ? 'Emita a nota na tela do pedido, depois da conferência.'
        : `Emita a nota ${PANEL}.`,
      reference: REF.issuing,
    });
  }
}
