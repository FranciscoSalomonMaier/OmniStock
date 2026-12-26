import { FiscalStatus } from '../orders/enums/order.enums';
import type { IssuanceAttemptStatus } from './fiscal-issuance-attempts';
import type { ShipmentRelease } from './providers/fiscal-provider.contracts';
import { ML_FULFILLMENT } from './providers/mercado-livre-fiscal.provider';

/**
 * WAITING: nothing to fix, the marketplace releases it later.
 * OK: confirmed. BLOCKED: an invoice cannot be requested until it is fixed.
 * PENDING: only known by asking the marketplace. UNKNOWN: asked, no answer.
 */
export type IssuanceCheckStatus =
  'OK' | 'BLOCKED' | 'WAITING' | 'PENDING' | 'UNKNOWN';
export type IssuanceCheckCode =
  | 'PAYMENT'
  | 'CHANNEL'
  | 'SHIPMENT'
  | 'RELEASE'
  | 'INVOICE'
  | 'CART'
  | 'LISTINGS';
export interface IssuanceCheck {
  code: IssuanceCheckCode;
  status: IssuanceCheckStatus;
  message: string;
  /** Listings or orders the message refers to. */
  details: string[];
}
/** NOT_APPLICABLE: the invoice exists, or the marketplace issues it itself. */
export type IssuanceSituation =
  'READY' | 'BLOCKED' | 'WAITING' | 'TO_CHECK' | 'NOT_APPLICABLE';

export interface IssuanceOrderFacts {
  paymentStatus: string;
  orderStatus: string;
  fiscalStatus: FiscalStatus;
  /** Request by Omni that still locks the order, if any. */
  attemptStatus: IssuanceAttemptStatus | null;
  channelCode: string | null;
  connectionStatus: string | null;
  invoicingStatus: string | null;
  shipmentId: string | null;
  logisticType: string | null;
}

export const issuanceCheck = (
  code: IssuanceCheckCode,
  status: IssuanceCheckStatus,
  message: string,
  details: string[] = [],
): IssuanceCheck => ({ code, status, message, details });

export function paymentCheck(
  o: Pick<IssuanceOrderFacts, 'paymentStatus' | 'orderStatus'>,
) {
  if (o.orderStatus === 'CANCELED')
    return issuanceCheck('PAYMENT', 'BLOCKED', 'O pedido está cancelado.');
  return o.paymentStatus === 'PAID'
    ? issuanceCheck('PAYMENT', 'OK', 'Pagamento aprovado.')
    : issuanceCheck(
        'PAYMENT',
        'BLOCKED',
        'O pagamento ainda não está aprovado.',
      );
}

function channelCheck(o: IssuanceOrderFacts) {
  if (o.channelCode !== 'MERCADO_LIVRE')
    return issuanceCheck(
      'CHANNEL',
      'BLOCKED',
      'Só pedidos do Mercado Livre podem ter nota pelo Omni.',
    );
  if (o.connectionStatus !== 'CONNECTED')
    return issuanceCheck(
      'CHANNEL',
      'BLOCKED',
      'A conta do Mercado Livre está desconectada. Reconecte em Canais de venda.',
    );
  if (o.invoicingStatus === 'NOT_ENABLED')
    return issuanceCheck(
      'CHANNEL',
      'BLOCKED',
      'O faturador desta conta está marcado como desativado em Fiscal > Marketplaces.',
    );
  return issuanceCheck('CHANNEL', 'OK', 'Conta do Mercado Livre conectada.');
}

function shipmentCheck(o: IssuanceOrderFacts) {
  if (o.logisticType === ML_FULFILLMENT)
    return issuanceCheck(
      'SHIPMENT',
      'BLOCKED',
      'Venda no Full: o Mercado Livre emite a nota sozinho.',
    );
  if (o.logisticType)
    return issuanceCheck('SHIPMENT', 'OK', 'Envio fora do Full.');
  return issuanceCheck(
    'SHIPMENT',
    'BLOCKED',
    o.shipmentId
      ? 'O tipo de envio ainda não foi identificado.'
      : 'O pedido não tem envio pelo Mercado Livre.',
  );
}

/** Midnight means a plain date; anything else is read in Brasília time. */
function dayOf(value: string | null) {
  if (!value) return null;
  const plain = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?.*)?$/.exec(
    value,
  );
  if (plain) return `${plain[3]}/${plain[2]}/${plain[1]}`;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function releaseCheck({ state, releaseDate }: ShipmentRelease) {
  const day = dayOf(releaseDate);
  switch (state) {
    case 'RELEASED':
      return issuanceCheck(
        'RELEASE',
        'OK',
        'O Mercado Livre liberou o envio e aguarda a nota.',
      );
    case 'WAITING':
      return issuanceCheck(
        'RELEASE',
        'WAITING',
        `O Mercado Livre ainda não liberou este envio para nota.${day ? ` Previsão: ${day}.` : ''}`,
      );
    case 'PASSED':
      return issuanceCheck(
        'RELEASE',
        'BLOCKED',
        'O envio já passou da etapa da nota. Confira no painel do Mercado Livre.',
      );
    case 'CANCELED':
      return issuanceCheck('RELEASE', 'BLOCKED', 'O envio foi cancelado.');
    default:
      return issuanceCheck(
        'RELEASE',
        'UNKNOWN',
        'O Mercado Livre não informou se o envio foi liberado para nota.',
      );
  }
}

export function invoiceCheck(
  o: Pick<IssuanceOrderFacts, 'fiscalStatus' | 'attemptStatus'>,
  confirmed: boolean,
) {
  switch (o.fiscalStatus) {
    case FiscalStatus.AUTHORIZED:
      return issuanceCheck(
        'INVOICE',
        'BLOCKED',
        'O pedido já tem nota autorizada.',
      );
    case FiscalStatus.PROCESSING:
      return issuanceCheck(
        'INVOICE',
        'BLOCKED',
        'Já existe uma nota em processamento. Aguarde o resultado.',
      );
    case FiscalStatus.CANCELED:
      return issuanceCheck(
        'INVOICE',
        'BLOCKED',
        'A nota deste pedido foi cancelada. Confira no painel do Mercado Livre antes de emitir outra.',
      );
    case FiscalStatus.REJECTED:
      return issuanceCheck(
        'INVOICE',
        'BLOCKED',
        'A última nota foi rejeitada. Corrija o motivo mostrado no pedido.',
      );
    default:
      if (o.attemptStatus === 'UNCERTAIN')
        return issuanceCheck(
          'INVOICE',
          'BLOCKED',
          'O Omni já pediu esta nota, mas o Mercado Livre não confirmou se ela foi criada. Confira no painel do Mercado Livre. Se não houver nota, emita por lá.',
        );
      if (o.attemptStatus)
        return issuanceCheck(
          'INVOICE',
          'BLOCKED',
          'O Omni já pediu esta nota. Aguarde o resultado.',
        );
      return confirmed
        ? issuanceCheck(
            'INVOICE',
            'OK',
            'O Mercado Livre confirmou que ainda não há nota.',
          )
        : issuanceCheck(
            'INVOICE',
            'PENDING',
            'Falta confirmar no Mercado Livre se já existe nota.',
          );
  }
}

/** What Omni knows without calling the marketplace. */
export function localIssuanceChecks(o: IssuanceOrderFacts): IssuanceCheck[] {
  return [
    paymentCheck(o),
    channelCheck(o),
    shipmentCheck(o),
    issuanceCheck(
      'RELEASE',
      'PENDING',
      'Falta conferir se o Mercado Livre liberou o envio para nota.',
    ),
    invoiceCheck(o, false),
    issuanceCheck(
      'CART',
      'PENDING',
      'Falta conferir se a compra tem outros pedidos.',
    ),
    issuanceCheck(
      'LISTINGS',
      'PENDING',
      'Falta conferir os dados fiscais dos anúncios.',
    ),
  ];
}

export function issuanceSituation(
  o: Pick<IssuanceOrderFacts, 'fiscalStatus' | 'logisticType'>,
  checks: IssuanceCheck[],
): IssuanceSituation {
  if (
    o.logisticType === ML_FULFILLMENT ||
    o.fiscalStatus === FiscalStatus.AUTHORIZED ||
    o.fiscalStatus === FiscalStatus.PROCESSING
  )
    return 'NOT_APPLICABLE';
  if (checks.some((c) => c.status === 'BLOCKED')) return 'BLOCKED';
  if (checks.some((c) => c.status === 'WAITING')) return 'WAITING';
  return checks.every((c) => c.status === 'OK') ? 'READY' : 'TO_CHECK';
}
