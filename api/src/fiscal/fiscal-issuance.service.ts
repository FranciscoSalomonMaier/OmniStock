import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MarketplaceConnectorError } from '../marketplace-connectors/core/marketplace-errors';
import { SalesChannelConnection } from '../sales-channels/entities/sales-channel-connection.entity';
import { SalesChannelCode } from '../sales-channels/enums/sales-channel.enums';
import { FiscalCredentials } from './fiscal-credentials';
import { FiscalDocumentsService } from './fiscal-documents.service';
import {
  invoiceCheck,
  IssuanceCheck,
  issuanceCheck,
  IssuanceOrderFacts,
  issuanceSituation,
  localIssuanceChecks,
  paymentCheck,
  releaseCheck,
} from './fiscal-issuance-checks';
import { STALE_SENDING } from './fiscal-issuance-attempts';
import { FiscalIssuanceSwitch } from './fiscal-issuance-switch';
import { FiscalSyncSource } from './fiscal-sync.jobs';
import {
  canCheckIssuance,
  IssuanceCheckProvider,
} from './providers/fiscal-provider.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';
import { sanitizeProviderText } from './providers/mercado-livre-invoice.mapper';

interface IssuanceRow extends IssuanceOrderFacts {
  channelCode: SalesChannelCode | null;
  id: string;
  internalNumber: string;
  externalOrderId: string | null;
  packId: string | null;
  connectionId: string | null;
  account: string | null;
  totalAmount: string;
  purchasedAt: Date | null;
  issuanceEnabled: boolean | null;
}
/** What one invoice would cover, for the person to confirm. */
export interface IssuancePreview {
  orders: Array<{
    id: string;
    internalNumber: string;
    externalOrderId: string;
    totalAmount: string;
  }>;
  items: Array<{ sku: string; name: string; quantity: string }>;
  totalAmount: string;
}
interface ItemRow {
  orderId: string;
  itemId: string | null;
  variationId: string | null;
  sku: string;
  name: string;
  quantity: string;
}

/** A just-made invoice lookup is reused instead of repeated. */
const FRESH_LOOKUP_MS = 10_000;

const SELECT = `
  SELECT o.id, o.internal_number AS "internalNumber", o.external_order_id AS "externalOrderId",
         o.marketplace_pack_id AS "packId", o.payment_status AS "paymentStatus", o.status AS "orderStatus",
         COALESCE(f.fiscal_status,o.fiscal_status) AS "fiscalStatus", o.total_amount AS "totalAmount",
         COALESCE(o.purchased_at,o.created_at) AS "purchasedAt",
         c.id AS "connectionId", c.display_name AS account, c.status AS "connectionStatus",
         ch.code AS "channelCode", fs.invoicing_status AS "invoicingStatus",
         fs.issuance_enabled AS "issuanceEnabled", att.status AS "attemptStatus",
         s.external_shipment_id AS "shipmentId", s.logistic_type AS "logisticType"`;
const FROM = `
    FROM orders o
LEFT JOIN order_fiscal_data f ON f.order_id=o.id AND f.company_id=o.company_id
LEFT JOIN sales_channel_connections c ON c.id=o.sales_channel_connection_id AND c.company_id=o.company_id
LEFT JOIN sales_channels ch ON ch.id=c.sales_channel_id
LEFT JOIN fiscal_channel_settings fs ON fs.sales_channel_connection_id=c.id AND fs.company_id=o.company_id
LEFT JOIN LATERAL (
      SELECT x.external_shipment_id, x.logistic_type FROM order_shipments x
       WHERE x.order_id=o.id AND x.company_id=o.company_id
       ORDER BY x.created_at DESC LIMIT 1) s ON true
LEFT JOIN LATERAL (
      SELECT CASE WHEN a.status='SENDING' AND a.requested_at < now() - ${STALE_SENDING}
                  THEN 'UNCERTAIN' ELSE a.status END AS status
        FROM fiscal_issuance_attempt_orders y
        JOIN fiscal_issuance_attempts a ON a.id=y.attempt_id AND a.company_id=y.company_id
       WHERE y.order_id=o.id AND y.company_id=o.company_id AND y.active LIMIT 1) att ON true`;

/**
 * Tells whether an order could have its invoice requested and what is missing.
 * Only reads: it never issues, and nothing here is a promise that the tax
 * authority will accept the invoice.
 */
@Injectable()
export class FiscalIssuanceService {
  constructor(
    private readonly db: DataSource,
    private readonly providers: FiscalProviderRegistry,
    private readonly credentials: FiscalCredentials,
    private readonly documents: FiscalDocumentsService,
    private readonly issuanceSwitch: FiscalIssuanceSwitch,
  ) {}

  private async row(companyId: string, orderId: string) {
    const [row] = await this.db.query<IssuanceRow[]>(
      `${SELECT} ${FROM} WHERE o.company_id=$1 AND o.id=$2`,
      [companyId, orderId],
    );
    if (!row) throw new NotFoundException('Pedido não encontrado.');
    return row;
  }

  private view(
    row: IssuanceRow,
    checks: IssuanceCheck[],
    checkedAt: Date | null = null,
    preview: IssuancePreview | null = null,
  ) {
    const situation = issuanceSituation(row, checks);
    const invoice = situation === 'READY' ? preview : null;
    return {
      order: {
        id: row.id,
        internalNumber: row.internalNumber,
        externalOrderId: row.externalOrderId,
        packId: row.packId,
        account: row.account,
        totalAmount: row.totalAmount,
        purchasedAt: row.purchasedAt,
        fiscalStatus: row.fiscalStatus,
        logisticType: row.logisticType,
      },
      situation,
      checks,
      checkedAt,
      invoice,
      /** The person may be offered to issue it (permission aside). */
      canIssue:
        !!invoice && this.issuanceSwitch.on && row.issuanceEnabled === true,
    };
  }

  /** Paid orders outside Full that still have no invoice, newest first. */
  async list(companyId: string, page = 1, limit = 20) {
    const where = `
      WHERE o.company_id=$1 AND ch.code='MERCADO_LIVRE'
        AND o.payment_status='PAID' AND o.status<>'CANCELED'
        AND COALESCE(f.fiscal_status,o.fiscal_status) NOT IN ('AUTHORIZED','CANCELED')
        AND s.logistic_type IS DISTINCT FROM 'fulfillment'`;
    const [rows, [{ total }]] = await Promise.all([
      this.db.query<IssuanceRow[]>(
        `${SELECT} ${FROM} ${where}
         ORDER BY COALESCE(o.purchased_at,o.created_at) DESC, o.id LIMIT $2 OFFSET $3`,
        [companyId, limit, (page - 1) * limit],
      ),
      this.db.query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total ${FROM} ${where}`,
        [companyId],
      ),
    ]);
    return {
      data: rows.map((r) => this.view(r, localIssuanceChecks(r))),
      meta: { total, page, limit },
    };
  }

  /** Same checks, confirmed at the marketplace with reads only. */
  async check(
    companyId: string,
    orderId: string,
    userId: string,
    { fresh = false } = {},
  ) {
    let row = await this.row(companyId, orderId);
    let checks = localIssuanceChecks(row);
    const provider = this.providers.get(row.channelCode);
    // Asking the marketplace cannot unblock what is already known.
    if (
      checks.some((c) => c.status === 'BLOCKED') ||
      !canCheckIssuance(provider) ||
      !row.connectionId ||
      !row.externalOrderId ||
      !row.shipmentId
    )
      return this.view(row, checks);
    const invoice = await this.confirmNoInvoice(
      companyId,
      orderId,
      userId,
      fresh,
    );
    row = await this.row(companyId, orderId);
    checks = [
      ...localIssuanceChecks(row).filter(
        (c) => !['RELEASE', 'INVOICE', 'CART', 'LISTINGS'].includes(c.code),
      ),
    ];
    const connection = await this.db
      .getRepository(SalesChannelConnection)
      .findOneOrFail({
        where: { id: row.connectionId!, companyId },
        relations: { channel: true },
      });
    const ask = { accountId: connection.externalAccountId!, accessToken: '' };
    try {
      ask.accessToken = await this.credentials.accessToken(connection);
    } catch (error) {
      const message = this.reason(error);
      checks.push(
        issuanceCheck('RELEASE', 'UNKNOWN', message),
        invoice,
        issuanceCheck('CART', 'UNKNOWN', message),
        issuanceCheck('LISTINGS', 'UNKNOWN', message),
      );
      return this.view(row, checks, new Date());
    }
    checks.push(await this.release(row.shipmentId!, provider, ask), invoice);
    const cart = await this.cart(companyId, row, provider, ask, (id) =>
      this.confirmNoInvoice(companyId, id, userId, fresh),
    );
    checks.push(cart.check);
    const items = await this.items(
      companyId,
      cart.orders.map((o) => o.id),
    );
    checks.push(await this.listings(items, provider, ask));
    return this.view(row, checks, new Date(), {
      orders: cart.orders.map((o) => ({
        id: o.id,
        internalNumber: o.internalNumber,
        externalOrderId: o.externalOrderId!,
        totalAmount: o.totalAmount,
      })),
      items: items.map(({ sku, name, quantity }) => ({ sku, name, quantity })),
      totalAmount: (
        cart.orders.reduce(
          (sum, o) => sum + Math.round(Number(o.totalAmount) * 100),
          0,
        ) / 100
      ).toFixed(2),
    });
  }

  private async release(
    externalShipmentId: string,
    provider: IssuanceCheckProvider,
    ask: { accountId: string; accessToken: string },
  ) {
    try {
      return releaseCheck(
        await provider.shipmentRelease({ ...ask, externalShipmentId }),
      );
    } catch (error) {
      return issuanceCheck('RELEASE', 'UNKNOWN', this.reason(error));
    }
  }

  private async confirmNoInvoice(
    companyId: string,
    orderId: string,
    userId: string,
    fresh: boolean,
  ) {
    const [last] = await this.db.query<
      Array<{ checkedAt: Date | null; error: string | null }>
    >(
      `SELECT last_checked_at AS "checkedAt", last_error_code AS error
         FROM order_fiscal_data WHERE company_id=$1 AND order_id=$2`,
      [companyId, orderId],
    );
    if (
      !fresh &&
      !last?.error &&
      last?.checkedAt &&
      Date.now() - last.checkedAt.getTime() < FRESH_LOOKUP_MS
    )
      return invoiceCheck(await this.row(companyId, orderId), true);
    // The user asked for it, but the manual throttle belongs to the button.
    const result = await this.documents.syncOrder(companyId, orderId, {
      source: FiscalSyncSource.ISSUANCE_CHECK,
      userId,
    });
    if (result.outcome === 'ERROR' || result.outcome === 'UNSUPPORTED')
      return issuanceCheck(
        'INVOICE',
        'UNKNOWN',
        result.error?.message ?? 'Não foi possível consultar a nota.',
      );
    return invoiceCheck(
      { fiscalStatus: result.fiscalStatus, attemptStatus: null },
      true,
    );
  }

  /**
   * One invoice covers every order of the purchase that goes in the same
   * shipment, so all of them must be known and paid.
   */
  private async cart(
    companyId: string,
    row: IssuanceRow,
    provider: IssuanceCheckProvider,
    ask: { accountId: string; accessToken: string },
    confirmNoInvoice: (orderId: string) => Promise<IssuanceCheck>,
  ): Promise<{ check: IssuanceCheck; orders: IssuanceRow[] }> {
    let external: string[];
    try {
      external = await provider.shipmentOrders({
        ...ask,
        externalShipmentId: row.shipmentId!,
      });
    } catch (error) {
      return {
        check: issuanceCheck('CART', 'UNKNOWN', this.reason(error)),
        orders: [row],
      };
    }
    if (!external.includes(row.externalOrderId!))
      return {
        check: issuanceCheck(
          'CART',
          'UNKNOWN',
          'O envio informado pelo Mercado Livre não corresponde a este pedido.',
        ),
        orders: [row],
      };
    const known = await this.db.query<IssuanceRow[]>(
      `${SELECT} ${FROM} WHERE o.company_id=$1 AND c.id=$2 AND o.external_order_id = ANY($3::text[])`,
      [companyId, row.connectionId, external],
    );
    const missing = external.filter(
      (id) => !known.some((o) => o.externalOrderId === id),
    );
    if (missing.length)
      return {
        check: issuanceCheck(
          'CART',
          'BLOCKED',
          'A compra tem pedidos que ainda não estão no Omni. Importe-os antes.',
          missing.map((id) => `Pedido ${id}`),
        ),
        orders: known,
      };
    const blocked: string[] = [],
      unknown: string[] = [];
    for (const o of known) {
      if (o.id === row.id) continue;
      const local = [paymentCheck(o), invoiceCheck(o, true)].find(
        (c) => c.status === 'BLOCKED',
      );
      const problem = local ?? (await confirmNoInvoice(o.id));
      if (problem.status !== 'OK')
        (problem.status === 'BLOCKED' ? blocked : unknown).push(
          `Pedido #${o.internalNumber}: ${problem.message}`,
        );
    }
    if (blocked.length)
      return {
        check: issuanceCheck(
          'CART',
          'BLOCKED',
          'Outro pedido da mesma compra impede a nota.',
          blocked,
        ),
        orders: known,
      };
    if (unknown.length)
      return {
        check: issuanceCheck(
          'CART',
          'UNKNOWN',
          'Falta confirmar outro pedido da mesma compra.',
          unknown,
        ),
        orders: known,
      };
    return {
      check:
        known.length > 1
          ? issuanceCheck(
              'CART',
              'OK',
              `Uma nota só para os ${known.length} pedidos da compra.`,
              known.map((o) => `Pedido #${o.internalNumber}`),
            )
          : issuanceCheck('CART', 'OK', 'A compra tem só este pedido.'),
      orders: known,
    };
  }

  private items(companyId: string, orderIds: string[]) {
    return this.db.query<ItemRow[]>(
      `SELECT order_id AS "orderId", external_item_id AS "itemId", external_variation_id AS "variationId",
              sku_snapshot AS sku, name_snapshot AS name, quantity
         FROM order_items WHERE company_id=$1 AND order_id = ANY($2::uuid[]) ORDER BY id`,
      [companyId, orderIds],
    );
  }

  private async listings(
    items: ItemRow[],
    provider: IssuanceCheckProvider,
    ask: { accountId: string; accessToken: string },
  ) {
    const unique = new Map(
      items.map((i) => [`${i.itemId}:${i.variationId ?? ''}`, i]),
    );
    const label = (i: ItemRow) =>
      `${i.name} (SKU ${i.sku}, ${i.itemId ?? 'sem anúncio'})`;
    const refused: string[] = [],
      unknown: string[] = [];
    let reason = '';
    for (const i of unique.values()) {
      if (!i.itemId) {
        unknown.push(label(i));
        reason ||= 'Há item sem anúncio identificado.';
        continue;
      }
      try {
        const allowed = await provider.canInvoiceListing({
          ...ask,
          externalItemId: i.itemId,
          externalVariationId: i.variationId,
        });
        if (!allowed) refused.push(label(i));
      } catch (error) {
        unknown.push(label(i));
        reason ||= this.reason(error);
      }
    }
    if (refused.length)
      return issuanceCheck(
        'LISTINGS',
        'BLOCKED',
        'O Mercado Livre diz que faltam dados fiscais nestes anúncios. Complete no painel do Mercado Livre.',
        refused,
      );
    if (unknown.length || !unique.size)
      return issuanceCheck(
        'LISTINGS',
        'UNKNOWN',
        reason || 'O pedido não tem itens para conferir.',
        unknown,
      );
    return issuanceCheck(
      'LISTINGS',
      'OK',
      'O Mercado Livre liberou os anúncios para faturar.',
    );
  }

  private reason(error: unknown) {
    return error instanceof MarketplaceConnectorError
      ? sanitizeProviderText(error.message, 300)
      : 'Não foi possível confirmar no Mercado Livre. Tente de novo em alguns minutos.';
  }
}
