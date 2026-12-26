import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { MarketplaceConnectorError } from '../marketplace-connectors/core/marketplace-errors';
import { FiscalStatus, OrderHistorySource } from '../orders/enums/order.enums';
import {
  Order,
  OrderFiscalData,
  OrderStatusHistory,
} from '../orders/entities/order.entity';
import { SalesChannelConnection } from '../sales-channels/entities/sales-channel-connection.entity';
import {
  FiscalDocument,
  FiscalDocumentEvent,
  FiscalDocumentOrder,
  FiscalDocumentOrigin,
  FiscalEnvironment,
} from './entities/fiscal-document.entity';
import {
  lockFiscalOrder,
  withdrawHomologationProjection,
} from './fiscal-projection';
import { settleIssuanceAttempt } from './fiscal-issuance-attempts';
import { FiscalChannelSetting } from './entities/fiscal-channel-setting.entity';
import { FiscalCredentials } from './fiscal-credentials';
import { FiscalSyncSource, FiscalXmlScheduler } from './fiscal-sync.jobs';
import {
  canQueryInvoices,
  NormalizedInvoice,
} from './providers/fiscal-provider.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';
import { sanitizeProviderText } from './providers/mercado-livre-invoice.mapper';
import { FiscalDocumentsQueryDto } from './fiscal-documents.dto';
import { effectiveInvoicingStatus } from './fiscal-invoicing-default';

export type FiscalSyncOutcome = 'FOUND' | 'NOT_FOUND' | 'ERROR' | 'UNSUPPORTED';
export interface FiscalSyncResult {
  outcome: FiscalSyncOutcome;
  fiscalStatus: FiscalStatus;
  documentId: string | null;
  /** Authorized document whose XML is not stored yet. */
  xmlPending?: boolean;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    retryAfterSeconds: number | null;
  } | null;
}
interface SyncOptions {
  source: FiscalSyncSource;
  userId?: string | null;
  correlationId?: string;
  /** Job mode: rethrow retryable provider errors so the queue retries. */
  throwRetryable?: boolean;
  /** The invoice is the answer to a request made by Omni. */
  issued?: boolean;
}

/** Statuses where an order still has no invoice. */
const NO_INVOICE = [
  FiscalStatus.NOT_ISSUED,
  FiscalStatus.PENDING,
  FiscalStatus.WAITING_MARKETPLACE,
  FiscalStatus.ERROR,
];
const MANUAL_THROTTLE_MS = 10_000;

/**
 * Fiscal status never goes back: an authorized invoice can only become
 * canceled, and a canceled one is final. Late or out-of-order answers from
 * webhooks, reconciliation and manual queries therefore cannot regress it.
 */
export function canMoveFiscalStatus(prev: FiscalStatus, next: FiscalStatus) {
  if (prev === next) return true;
  if (prev === FiscalStatus.CANCELED) return false;
  if (prev === FiscalStatus.AUTHORIZED) return next === FiscalStatus.CANCELED;
  return true;
}

@Injectable()
export class FiscalDocumentsService {
  private readonly log = new Logger(FiscalDocumentsService.name);
  constructor(
    private readonly db: DataSource,
    private readonly providers: FiscalProviderRegistry,
    private readonly credentials: FiscalCredentials,
    @Optional() private readonly xmlScheduler?: FiscalXmlScheduler,
  ) {}

  private async loadOrder(companyId: string, orderId: string) {
    const order = await this.db
      .getRepository(Order)
      .findOneBy({ companyId, id: orderId });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    return order;
  }

  private async connectionOf(order: Order) {
    if (!order.salesChannelConnectionId) return null;
    return this.db.getRepository(SalesChannelConnection).findOne({
      where: { id: order.salesChannelConnectionId, companyId: order.companyId },
      relations: { channel: true },
    });
  }

  /** Queries the channel for the order's invoice and records the result. */
  async syncOrder(
    companyId: string,
    orderId: string,
    options: SyncOptions,
  ): Promise<FiscalSyncResult> {
    const correlationId = options.correlationId ?? randomUUID();
    const order = await this.loadOrder(companyId, orderId);
    const current = await this.db
      .getRepository(OrderFiscalData)
      .findOneBy({ companyId, orderId });
    if (
      options.source === FiscalSyncSource.MANUAL &&
      current?.lastCheckedAt &&
      Date.now() - current.lastCheckedAt.getTime() < MANUAL_THROTTLE_MS
    )
      throw new HttpException(
        'A nota deste pedido acabou de ser consultada. Aguarde alguns segundos.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const connection = await this.connectionOf(order);
    const provider = this.providers.get(connection?.channel?.code);
    if (
      !connection ||
      !order.externalOrderId ||
      !connection.externalAccountId ||
      !canQueryInvoices(provider)
    )
      return {
        outcome: 'UNSUPPORTED',
        fiscalStatus: order.fiscalStatus,
        documentId: current?.invoiceId ?? null,
        error: null,
      };
    let invoice: NormalizedInvoice | null;
    try {
      invoice = await provider.queryOrderInvoice({
        accessToken: await this.credentials.accessToken(connection),
        accountId: connection.externalAccountId,
        externalOrderId: order.externalOrderId,
      });
    } catch (error) {
      const e =
        error instanceof MarketplaceConnectorError
          ? error
          : new MarketplaceConnectorError(
              'UNKNOWN_PROVIDER_ERROR',
              'Falha inesperada ao consultar a nota.',
              true,
            );
      const message = sanitizeProviderText(e.message, 500);
      await this.recordError(order, e.code, message, options, correlationId);
      if (options.throwRetryable && e.retryable) throw e;
      return {
        outcome: 'ERROR',
        fiscalStatus: order.fiscalStatus,
        documentId: current?.invoiceId ?? null,
        error: {
          code: e.code,
          message,
          retryable: e.retryable,
          retryAfterSeconds: e.retryAfterSeconds,
        },
      };
    }
    const result = await this.db.transaction((m) =>
      this.apply(
        m,
        order,
        connection,
        provider.name,
        invoice,
        options,
        correlationId,
      ),
    );
    await this.requestXml(companyId, result, options.source);
    return result;
  }

  private async requestXml(
    companyId: string,
    result: FiscalSyncResult,
    source: FiscalSyncSource,
  ) {
    if (result.xmlPending && result.documentId && this.xmlScheduler)
      // The XML is fetched by the queue; a scheduling failure is retried by
      // the periodic scan and never fails the invoice query.
      await this.xmlScheduler
        .scheduleXml(companyId, result.documentId, source)
        .catch((error: unknown) =>
          this.log.warn({
            event: 'fiscal.xml.schedule_failed',
            companyId,
            documentId: result.documentId,
            error: error instanceof Error ? error.name : 'unknown',
          }),
        );
  }

  /**
   * Records the invoice the marketplace returned to a request by Omni, for
   * every order it covers, through the same path as a queried invoice.
   */
  async recordIssued(
    companyId: string,
    orderIds: string[],
    invoice: NormalizedInvoice,
    options: SyncOptions,
  ) {
    const correlationId = options.correlationId ?? randomUUID();
    const orders: Order[] = [];
    for (const id of [...orderIds].sort())
      orders.push(await this.loadOrder(companyId, id));
    const connection = await this.connectionOf(orders[0]);
    if (!connection) throw new NotFoundException('Conexão não encontrada.');
    const provider = this.providers.get(connection.channel?.code);
    const results = await this.db.transaction(async (m) => {
      const done: FiscalSyncResult[] = [];
      for (const order of orders)
        done.push(
          await this.apply(
            m,
            order,
            connection,
            provider.name,
            invoice,
            { ...options, issued: true },
            correlationId,
          ),
        );
      return done;
    });
    await this.requestXml(companyId, results[0], options.source);
    return results[0];
  }

  private async lockOrder(m: EntityManager, order: Order) {
    await lockFiscalOrder(m, order.companyId, order.id);
  }

  private async fiscalRow(m: EntityManager, order: Order) {
    const repo = m.getRepository(OrderFiscalData);
    let row = await repo
      .createQueryBuilder('f')
      .setLock('pessimistic_write')
      .where('f.companyId=:companyId AND f.orderId=:orderId', {
        companyId: order.companyId,
        orderId: order.id,
      })
      .getOne();
    if (!row) {
      await repo.insert({
        companyId: order.companyId,
        orderId: order.id,
        fiscalName: 'Comprador',
        fiscalStatus: FiscalStatus.NOT_ISSUED,
      });
      row = await repo.findOneByOrFail({
        companyId: order.companyId,
        orderId: order.id,
      });
    }
    return row;
  }

  private event(
    m: EntityManager,
    data: Partial<FiscalDocumentEvent> &
      Pick<
        FiscalDocumentEvent,
        'companyId' | 'source' | 'action' | 'correlationId'
      >,
  ) {
    const repo = m.getRepository(FiscalDocumentEvent);
    return repo.save(
      repo.create({
        fiscalDocumentId: null,
        orderId: null,
        previousStatus: null,
        newStatus: null,
        details: null,
        performedBy: null,
        ...data,
      }),
    );
  }

  private async recordError(
    order: Order,
    code: string,
    message: string,
    options: SyncOptions,
    correlationId: string,
  ) {
    await this.db.transaction(async (m) => {
      await this.lockOrder(m, order);
      const row = await this.fiscalRow(m, order);
      await m.getRepository(OrderFiscalData).update(
        { id: row.id },
        {
          lastCheckedAt: new Date(),
          lastErrorCode: code,
          lastErrorMessage: message,
        },
      );
      await this.event(m, {
        companyId: order.companyId,
        orderId: order.id,
        source: options.source,
        action: 'QUERY_FAILED',
        details: { code, message },
        performedBy: options.userId ?? null,
        correlationId,
      });
    });
  }

  private async setOrderStatus(
    m: EntityManager,
    order: Order,
    row: OrderFiscalData,
    next: FiscalStatus,
    patch: Partial<OrderFiscalData>,
    options: SyncOptions,
    correlationId: string,
    invoicedAt: Date | null,
  ) {
    const fresh = await m
      .getRepository(Order)
      .createQueryBuilder('o')
      .setLock('pessimistic_write')
      .where('o.id=:id AND o.companyId=:companyId', {
        id: order.id,
        companyId: order.companyId,
      })
      .getOneOrFail();
    const previous = row.fiscalStatus;
    await m.getRepository(OrderFiscalData).update(
      { id: row.id },
      {
        ...patch,
        fiscalStatus: next,
        lastCheckedAt: new Date(),
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    );
    if (fresh.fiscalStatus !== next || (invoicedAt && !fresh.invoicedAt))
      await m.getRepository(Order).update(
        { id: fresh.id, companyId: fresh.companyId },
        {
          fiscalStatus: next,
          ...(invoicedAt && !fresh.invoicedAt ? { invoicedAt } : {}),
        },
      );
    if (previous !== next || fresh.fiscalStatus !== next)
      await m.getRepository(OrderStatusHistory).insert({
        companyId: fresh.companyId,
        orderId: fresh.id,
        previousOrderStatus: fresh.status,
        newOrderStatus: fresh.status,
        previousPaymentStatus: fresh.paymentStatus,
        newPaymentStatus: fresh.paymentStatus,
        previousShippingStatus: fresh.shippingStatus,
        newShippingStatus: fresh.shippingStatus,
        previousFiscalStatus: fresh.fiscalStatus,
        newFiscalStatus: next,
        source: OrderHistorySource.FISCAL,
        externalEventId: null,
        changedByUserId: options.userId ?? null,
        reason: 'Situação fiscal consultada no marketplace.',
        metadata: { correlationId, source: options.source },
        occurredAt: new Date(),
      });
    return previous;
  }

  private async apply(
    m: EntityManager,
    order: Order,
    connection: SalesChannelConnection,
    providerName: string,
    invoice: NormalizedInvoice | null,
    options: SyncOptions,
    correlationId: string,
  ): Promise<FiscalSyncResult> {
    await this.lockOrder(m, order);
    const row = await this.fiscalRow(m, order);
    if (!invoice) {
      const next = NO_INVOICE.includes(row.fiscalStatus)
        ? FiscalStatus.WAITING_MARKETPLACE
        : row.fiscalStatus;
      const previous = await this.setOrderStatus(
        m,
        order,
        row,
        next,
        {},
        options,
        correlationId,
        null,
      );
      if (previous !== next || options.source === FiscalSyncSource.MANUAL)
        await this.event(m, {
          companyId: order.companyId,
          orderId: order.id,
          source: options.source,
          action: 'NOT_FOUND',
          previousStatus: previous,
          newStatus: next,
          performedBy: options.userId ?? null,
          correlationId,
        });
      return {
        outcome: 'NOT_FOUND',
        fiscalStatus: next,
        documentId: row.invoiceId,
        error: null,
      };
    }
    const docs = m.getRepository(FiscalDocument);
    await docs
      .createQueryBuilder()
      .insert()
      .values({
        companyId: order.companyId,
        salesChannelConnectionId: connection.id,
        provider: providerName,
        origin: FiscalDocumentOrigin.MARKETPLACE,
        externalInvoiceId: invoice.externalId,
        status: invoice.status,
      })
      .orIgnore()
      .execute();
    const doc = await docs
      .createQueryBuilder('d')
      .setLock('pessimistic_write')
      .where(
        'd.companyId=:companyId AND d.provider=:provider AND d.externalInvoiceId=:externalId',
        {
          companyId: order.companyId,
          provider: providerName,
          externalId: invoice.externalId,
        },
      )
      .getOneOrFail();
    const previousDocStatus = doc.status;
    const accepted = canMoveFiscalStatus(doc.status, invoice.status);
    if (accepted) {
      Object.assign(doc, {
        status: invoice.status,
        environment:
          invoice.environment === 'UNKNOWN'
            ? doc.environment
            : (invoice.environment as FiscalEnvironment),
        externalStatus: invoice.externalStatus,
        transactionType: invoice.transactionType ?? doc.transactionType,
        invoiceNumber: invoice.number ?? doc.invoiceNumber,
        invoiceSeries: invoice.series ?? doc.invoiceSeries,
        accessKey: invoice.accessKey ?? doc.accessKey,
        protocol: invoice.protocol ?? doc.protocol,
        issuedAt: invoice.issuedAt ?? doc.issuedAt,
        authorizedAt: invoice.authorizedAt ?? doc.authorizedAt,
        canceledAt: invoice.canceledAt ?? doc.canceledAt,
        xmlAvailable: invoice.xmlAvailable || doc.xmlAvailable,
        lastErrorCode: invoice.errors[0]?.code || null,
        lastErrorMessage: invoice.errors.length
          ? invoice.errors
              .map((e) => `${e.code}: ${e.message}`)
              .join(' | ')
              .slice(0, 500)
          : null,
      });
      if (previousDocStatus !== invoice.status) doc.version++;
    }
    doc.lastCheckedAt = new Date();
    await docs.save(doc);
    await m
      .createQueryBuilder()
      .insert()
      .into(FiscalDocumentOrder)
      .values({
        companyId: order.companyId,
        fiscalDocumentId: doc.id,
        orderId: order.id,
      })
      .orIgnore()
      .execute();
    if (
      previousDocStatus !== doc.status ||
      options.source === FiscalSyncSource.MANUAL ||
      options.issued ||
      !accepted
    )
      await this.event(m, {
        companyId: order.companyId,
        orderId: order.id,
        fiscalDocumentId: doc.id,
        source: options.source,
        action: !accepted
          ? 'REGRESSION_IGNORED'
          : previousDocStatus !== doc.status
            ? 'STATUS_CHANGED'
            : options.issued
              ? 'ISSUE_ANSWERED'
              : 'QUERIED',
        previousStatus: previousDocStatus,
        newStatus: accepted ? doc.status : invoice.status,
        details: {
          externalStatus: invoice.externalStatus,
          errors: invoice.errors,
        },
        performedBy: options.userId ?? null,
        correlationId,
      });
    if (!doc.transactionType || doc.transactionType === 'sale')
      await settleIssuanceAttempt(m, order.companyId, order.id, invoice);
    // A homologation invoice has no fiscal value: kept, never projected, and
    // an earlier projection from it is withdrawn.
    if (doc.environment === FiscalEnvironment.HOMOLOGATION) {
      await withdrawHomologationProjection(m, doc, {
        source: options.source,
        userId: options.userId ?? null,
        correlationId,
      });
      const fresh = await m
        .getRepository(OrderFiscalData)
        .findOneByOrFail({ id: row.id });
      await this.setOrderStatus(
        m,
        order,
        fresh,
        NO_INVOICE.includes(fresh.fiscalStatus)
          ? FiscalStatus.WAITING_MARKETPLACE
          : fresh.fiscalStatus,
        {},
        options,
        correlationId,
        null,
      );
      const after = await m
        .getRepository(OrderFiscalData)
        .findOneByOrFail({ id: row.id });
      return {
        outcome: 'FOUND',
        fiscalStatus: after.fiscalStatus,
        documentId: doc.id,
        xmlPending:
          doc.status === FiscalStatus.AUTHORIZED &&
          !!doc.accessKey &&
          !doc.xmlStorageKey,
        error: null,
      };
    }
    // Only the sale invoice describes the order; other documents (returns,
    // credit notes, Full transfers) are kept but not projected.
    const isSale = !doc.transactionType || doc.transactionType === 'sale';
    const sameInvoice = !row.invoiceId || row.invoiceId === doc.id;
    let next = row.fiscalStatus;
    if (
      isSale &&
      canMoveFiscalStatus(row.fiscalStatus, doc.status) &&
      (sameInvoice ||
        ![FiscalStatus.AUTHORIZED, FiscalStatus.CANCELED].includes(
          row.fiscalStatus,
        ))
    )
      next = doc.status;
    const projected = next === doc.status && isSale;
    await this.setOrderStatus(
      m,
      order,
      row,
      next,
      projected
        ? {
            invoiceId: doc.id,
            invoiceAccessKey: doc.accessKey,
            invoiceNumber: doc.invoiceNumber,
            invoiceSeries: doc.invoiceSeries,
            issuedAt: doc.authorizedAt ?? doc.issuedAt,
          }
        : {},
      options,
      correlationId,
      projected && next === FiscalStatus.AUTHORIZED
        ? (doc.authorizedAt ?? doc.issuedAt ?? new Date())
        : null,
    );
    return {
      outcome: 'FOUND',
      fiscalStatus: next,
      documentId: doc.id,
      xmlPending:
        doc.status === FiscalStatus.AUTHORIZED &&
        !!doc.accessKey &&
        !doc.xmlStorageKey,
      error: null,
    };
  }

  /** Fiscal section of an order: projection, documents, history, capabilities. */
  async orderView(companyId: string, orderId: string, issuanceEnabled = false) {
    const order = await this.loadOrder(companyId, orderId);
    const [fiscal, documents, events, shipment, connection] = await Promise.all(
      [
        this.db
          .getRepository(OrderFiscalData)
          .findOneBy({ companyId, orderId }),
        this.db
          .getRepository(FiscalDocument)
          .createQueryBuilder('d')
          .innerJoin(
            FiscalDocumentOrder,
            'l',
            'l.fiscal_document_id=d.id AND l.company_id=d.company_id',
          )
          .where('d.companyId=:companyId AND l.order_id=:orderId', {
            companyId,
            orderId,
          })
          .orderBy('d.created_at', 'DESC')
          .getMany(),
        this.db
          .getRepository(FiscalDocumentEvent)
          .createQueryBuilder('e')
          .where(
            `e.companyId=:companyId AND (e.orderId=:orderId OR e.fiscal_document_id IN (
               SELECT l.fiscal_document_id FROM fiscal_document_orders l
                WHERE l.company_id=:companyId AND l.order_id=:orderId))`,
            { companyId, orderId },
          )
          .orderBy('e.created_at', 'DESC')
          .take(20)
          .getMany(),
        this.db.query<Array<{ logisticType: string | null }>>(
          'SELECT logistic_type AS "logisticType" FROM order_shipments WHERE company_id=$1 AND order_id=$2 ORDER BY created_at DESC LIMIT 1',
          [companyId, orderId],
        ),
        this.connectionOf(order),
      ],
    );
    const provider = this.providers.get(connection?.channel?.code);
    const setting = connection
      ? await this.db
          .getRepository(FiscalChannelSetting)
          .findOneBy({ companyId, salesChannelConnectionId: connection.id })
      : null;
    const invoicing = effectiveInvoicingStatus(
      provider,
      setting?.invoicingStatus,
    );
    const logisticType = shipment[0]?.logisticType ?? null;
    return {
      order: {
        id: order.id,
        internalNumber: order.internalNumber,
        externalOrderId: order.externalOrderId,
        marketplacePackId: order.marketplacePackId,
        paymentStatus: order.paymentStatus,
        fiscalStatus: order.fiscalStatus,
        invoicedAt: order.invoicedAt,
      },
      fiscal: fiscal && {
        status: fiscal.fiscalStatus,
        documentId: fiscal.invoiceId,
        invoiceNumber: fiscal.invoiceNumber,
        invoiceSeries: fiscal.invoiceSeries,
        accessKey: fiscal.invoiceAccessKey,
        issuedAt: fiscal.issuedAt,
        lastCheckedAt: fiscal.lastCheckedAt,
        lastErrorCode: fiscal.lastErrorCode,
        lastErrorMessage: fiscal.lastErrorMessage,
      },
      channel: connection && {
        connectionId: connection.id,
        displayName: connection.displayName,
        channelCode: connection.channel.code,
        provider: provider.name,
        invoicingStatus: invoicing.status,
        invoicingStatusSource: invoicing.source,
      },
      logisticType,
      capabilities: provider.getCapabilities({
        logisticType,
        issuanceEnabled,
      }),
      documents: documents.map((d) => this.documentView(d)),
      events: events.map((e) => ({
        id: e.id,
        documentId: e.fiscalDocumentId,
        source: e.source,
        action: e.action,
        previousStatus: e.previousStatus,
        newStatus: e.newStatus,
        details: e.details,
        performedBy: e.performedBy,
        createdAt: e.createdAt,
      })),
    };
  }

  private documentView(d: FiscalDocument) {
    return {
      id: d.id,
      connectionId: d.salesChannelConnectionId,
      provider: d.provider,
      origin: d.origin,
      externalInvoiceId: d.externalInvoiceId,
      transactionType: d.transactionType,
      status: d.status,
      environment: d.environment,
      externalStatus: d.externalStatus,
      invoiceNumber: d.invoiceNumber,
      invoiceSeries: d.invoiceSeries,
      accessKey: d.accessKey,
      protocol: d.protocol,
      issuedAt: d.issuedAt,
      authorizedAt: d.authorizedAt,
      canceledAt: d.canceledAt,
      xmlAvailable: d.xmlAvailable,
      xmlStored: !!d.xmlStorageKey,
      lastErrorCode: d.lastErrorCode,
      lastErrorMessage: d.lastErrorMessage,
      lastCheckedAt: d.lastCheckedAt,
    };
  }

  async list(companyId: string, q: FiscalDocumentsQueryDto) {
    const page = q.page || 1,
      limit = q.limit || 20;
    const qb = this.db
      .getRepository(FiscalDocument)
      .createQueryBuilder('d')
      .where('d.companyId=:companyId', { companyId });
    if (q.status) qb.andWhere('d.status=:status', { status: q.status });
    if (q.connectionId)
      qb.andWhere('d.salesChannelConnectionId=:connectionId', {
        connectionId: q.connectionId,
      });
    if (q.from)
      qb.andWhere('COALESCE(d.authorized_at,d.issued_at,d.created_at)>=:from', {
        from: q.from,
      });
    if (q.to)
      qb.andWhere('COALESCE(d.authorized_at,d.issued_at,d.created_at)<:to', {
        to: q.to,
      });
    if (q.invoiceNumber)
      qb.andWhere('d.invoiceNumber=:number', { number: q.invoiceNumber });
    if (q.orderNumber)
      qb.andWhere(
        `EXISTS(SELECT 1 FROM fiscal_document_orders l JOIN orders o ON o.id=l.order_id AND o.company_id=l.company_id
          WHERE l.fiscal_document_id=d.id AND l.company_id=d.company_id
            AND (o.internal_number::text=:orderNumber OR o.external_order_id=:orderNumber))`,
        { orderNumber: q.orderNumber },
      );
    const [rows, total] = await qb
      .orderBy('COALESCE(d.authorized_at,d.issued_at,d.created_at)', 'DESC')
      .addOrderBy('d.id')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const links = rows.length
      ? await this.db.query<
          Array<{
            documentId: string;
            orderId: string;
            internalNumber: string;
            externalOrderId: string | null;
          }>
        >(
          `SELECT l.fiscal_document_id AS "documentId", o.id AS "orderId", o.internal_number AS "internalNumber", o.external_order_id AS "externalOrderId"
             FROM fiscal_document_orders l JOIN orders o ON o.id=l.order_id AND o.company_id=l.company_id
            WHERE l.company_id=$1 AND l.fiscal_document_id = ANY($2::uuid[])
            ORDER BY o.internal_number`,
          [companyId, rows.map((d) => d.id)],
        )
      : [];
    return {
      data: rows.map((d) => ({
        ...this.documentView(d),
        orders: links
          .filter((l) => l.documentId === d.id)
          .map(({ orderId, internalNumber, externalOrderId }) => ({
            orderId,
            internalNumber,
            externalOrderId,
          })),
      })),
      meta: { total, page, limit },
    };
  }

  /**
   * Orders worth re-checking: paid, recent, still without a final invoice,
   * on connections with the Faturador on: declared ENABLED, or no declaration
   * on a channel whose invoice lookup is implemented (on by default).
   */
  async reconciliationCandidates(limit: number) {
    return this.db.query<Array<{ companyId: string; orderId: string }>>(
      `SELECT o.company_id AS "companyId", o.id AS "orderId"
         FROM orders o
         JOIN order_fiscal_data f ON f.order_id=o.id AND f.company_id=o.company_id
         JOIN sales_channel_connections c ON c.id=o.sales_channel_connection_id AND c.company_id=o.company_id
              AND c.status='CONNECTED'
         JOIN sales_channels ch ON ch.id=c.sales_channel_id
    LEFT JOIN fiscal_channel_settings s ON s.sales_channel_connection_id=c.id AND s.company_id=o.company_id
        WHERE o.payment_status='PAID' AND o.status<>'CANCELED'
          AND f.fiscal_status IN ('NOT_ISSUED','PENDING','WAITING_MARKETPLACE','PROCESSING','ERROR')
          AND COALESCE(o.purchased_at,o.created_at) > now() - interval '30 days'
          AND (f.last_checked_at IS NULL OR f.last_checked_at < now() - interval '20 minutes')
          AND (s.invoicing_status='ENABLED'
               OR (COALESCE(s.invoicing_status,'UNKNOWN')='UNKNOWN' AND ch.code::text = ANY($2::text[])))
        ORDER BY f.last_checked_at NULLS FIRST, o.id
        LIMIT $1`,
      [limit, this.providers.invoiceQueryChannels()],
    );
  }

  /** Takes pending billing outbox rows (orders ready for invoicing). */
  async takeBillingOutbox(limit: number) {
    return this.db.transaction(async (m) => {
      const rows = await m.query<
        Array<{ id: string; companyId: string; orderId: string }>
      >(
        `SELECT id, company_id AS "companyId", order_id AS "orderId" FROM order_billing_outbox
          WHERE status='PENDING' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [limit],
      );
      if (rows.length)
        await m.query(
          `UPDATE order_billing_outbox SET status='PUBLISHED', published_at=now(), attempts=attempts+1, updated_at=now()
            WHERE id = ANY($1::uuid[])`,
          [rows.map((r) => r.id)],
        );
      return rows;
    });
  }
}
