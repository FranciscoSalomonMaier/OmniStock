import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { SalesChannelConnection } from '../sales-channels/entities/sales-channel-connection.entity';
import { FiscalDocumentEvent } from './entities/fiscal-document.entity';
import { FiscalCredentials } from './fiscal-credentials';
import { ConfirmIssuanceDto } from './fiscal-documents.dto';
import { FiscalDocumentsService } from './fiscal-documents.service';
import {
  IssuanceAttemptStatus,
  STALE_SENDING,
} from './fiscal-issuance-attempts';
import { FiscalIssuanceService } from './fiscal-issuance.service';
import { FiscalIssuanceSwitch } from './fiscal-issuance-switch';
import { lockFiscalOrder } from './fiscal-projection';
import { FiscalLookupScheduler, FiscalSyncSource } from './fiscal-sync.jobs';
import {
  canRequestIssuance,
  IssuanceAnswer,
} from './providers/fiscal-provider.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';

export interface IssuanceAttemptView {
  id: string;
  status: IssuanceAttemptStatus;
  requestedAt: Date;
  requestedBy: string | null;
  finishedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const FOLLOW_UP_MS = 30_000;
const OFF = 'A emissão de notas pelo Omni está desligada para esta conta.';
const ALREADY = 'Já existe um pedido de nota em andamento para esta compra.';

/**
 * Asks the marketplace to issue a real invoice. The only place that writes
 * at the Faturador, with these rules:
 * - off unless the server and the account switches are both on;
 * - every check runs again, live, right before the request;
 * - the request is registered first, and the database allows one open request
 *   per order;
 * - it is sent once, here, by a person. No queue, retry or schedule sends it.
 *   Without a reliable answer the order stays locked and is only queried.
 */
@Injectable()
export class FiscalIssuanceRequestService {
  private readonly log = new Logger(FiscalIssuanceRequestService.name);
  constructor(
    private readonly db: DataSource,
    private readonly providers: FiscalProviderRegistry,
    private readonly credentials: FiscalCredentials,
    private readonly documents: FiscalDocumentsService,
    private readonly checks: FiscalIssuanceService,
    private readonly issuanceSwitch: FiscalIssuanceSwitch,
    @Optional() private readonly lookups?: FiscalLookupScheduler,
  ) {}

  /** Whether issuing is on for the order's account, and the last request. */
  async status(companyId: string, orderId: string) {
    const [account] = await this.db.query<Array<{ enabled: boolean | null }>>(
      `SELECT s.issuance_enabled AS enabled FROM orders o
         JOIN fiscal_channel_settings s ON s.sales_channel_connection_id=o.sales_channel_connection_id AND s.company_id=o.company_id
        WHERE o.company_id=$1 AND o.id=$2`,
      [companyId, orderId],
    );
    const [attempt] = await this.db.query<IssuanceAttemptView[]>(
      `SELECT a.id,
              CASE WHEN a.status='SENDING' AND a.requested_at < now() - ${STALE_SENDING}
                   THEN 'UNCERTAIN' ELSE a.status END AS status,
              a.requested_at AS "requestedAt", u.name AS "requestedBy", a.finished_at AS "finishedAt",
              a.error_code AS "errorCode", a.error_message AS "errorMessage"
         FROM fiscal_issuance_attempt_orders x
         JOIN fiscal_issuance_attempts a ON a.id=x.attempt_id AND a.company_id=x.company_id
         JOIN users u ON u.id=a.requested_by
        WHERE x.company_id=$1 AND x.order_id=$2
        ORDER BY a.requested_at DESC LIMIT 1`,
      [companyId, orderId],
    );
    return {
      enabled: this.issuanceSwitch.on && account?.enabled === true,
      attempt: attempt ?? null,
    };
  }

  async request(
    companyId: string,
    orderId: string,
    userId: string,
    confirmed: ConfirmIssuanceDto,
  ) {
    const connection = await this.connectionOf(companyId, orderId);
    await this.assertOn(this.db.manager, companyId, connection.id);
    const provider = this.providers.get(connection.channel.code);
    if (!canRequestIssuance(provider) || !connection.externalAccountId)
      throw new ConflictException('Este canal não emite notas pelo Omni.');

    const view = await this.checks.check(companyId, orderId, userId, {
      fresh: true,
    });
    if (view.situation !== 'READY' || !view.invoice)
      return { outcome: 'NOT_READY' as const, view };
    const ids = view.invoice.orders.map((o) => o.id).sort();
    if (
      ids.join() !== [...new Set(confirmed.orderIds)].sort().join() ||
      view.invoice.totalAmount !== confirmed.totalAmount
    )
      throw new ConflictException(
        'A compra mudou depois da conferência. Nada foi enviado. Confira os dados e confirme de novo.',
      );
    const accessToken = await this.credentials.accessToken(connection);

    const correlationId = randomUUID();
    const attemptId = await this.register({
      companyId,
      connectionId: connection.id,
      provider: provider.name,
      orderIds: ids,
      totalAmount: view.invoice.totalAmount,
      userId,
      correlationId,
    });
    const context = { companyId, attemptId, orderIds: ids, userId };
    let answer: IssuanceAnswer;
    try {
      answer = await provider.requestIssuance({
        accessToken,
        accountId: connection.externalAccountId,
        externalOrderIds: view.invoice.orders.map((o) => o.externalOrderId),
      });
      if (answer.outcome === 'INVOICE')
        await this.documents.recordIssued(companyId, ids, answer.invoice, {
          source: FiscalSyncSource.ISSUANCE,
          userId,
          correlationId,
        });
    } catch (error) {
      // The request may have gone through: never treated as "not issued".
      this.log.error({
        event: 'fiscal.issuance.unexpected',
        correlationId,
        companyId,
        attemptId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      answer = {
        outcome: 'UNCERTAIN',
        code: 'UNEXPECTED_FAILURE',
        message: 'A resposta do Mercado Livre não pôde ser registrada.',
      };
    }
    // Recording the invoice settles the request; otherwise it is closed here,
    // and an answer that settled nothing leaves a doubt, not a free order.
    await this.close(
      context,
      answer.outcome === 'INVOICE'
        ? {
            outcome: 'UNCERTAIN',
            code: 'NOT_SETTLED',
            message: 'A nota devolvida não corresponde a uma venda.',
          }
        : answer,
      correlationId,
    );
    if (answer.outcome === 'UNCERTAIN')
      await this.documents
        .syncOrder(companyId, orderId, {
          source: FiscalSyncSource.ISSUANCE,
          userId,
          correlationId,
        })
        .catch(() => undefined);
    const { attempt } = await this.status(companyId, orderId);
    if (attempt && ['PROCESSING', 'UNCERTAIN'].includes(attempt.status))
      await this.followUp(companyId, ids);
    this.log.log({
      event: 'fiscal.issuance',
      correlationId,
      companyId,
      attemptId,
      orders: ids.length,
      status: attempt?.status ?? null,
      errorCode: attempt?.errorCode ?? null,
    });
    return { outcome: attempt?.status ?? 'UNCERTAIN', attempt };
  }

  private async connectionOf(companyId: string, orderId: string) {
    const [order] = await this.db.query<Array<{ connectionId: string | null }>>(
      'SELECT sales_channel_connection_id AS "connectionId" FROM orders WHERE company_id=$1 AND id=$2',
      [companyId, orderId],
    );
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const connection =
      order.connectionId &&
      (await this.db.getRepository(SalesChannelConnection).findOne({
        where: { id: order.connectionId, companyId },
        relations: { channel: true },
      }));
    if (!connection)
      throw new ConflictException('O pedido não é de um marketplace.');
    return connection;
  }

  private async assertOn(
    m: EntityManager,
    companyId: string,
    connectionId: string,
  ) {
    const [account] = this.issuanceSwitch.on
      ? await m.query<Array<{ enabled: boolean }>>(
          'SELECT issuance_enabled AS enabled FROM fiscal_channel_settings WHERE company_id=$1 AND sales_channel_connection_id=$2',
          [companyId, connectionId],
        )
      : [];
    if (account?.enabled !== true) throw new ConflictException(OFF);
  }

  /** Commits the request before anything is sent. */
  private async register(d: {
    companyId: string;
    connectionId: string;
    provider: string;
    orderIds: string[];
    totalAmount: string;
    userId: string;
    correlationId: string;
  }) {
    try {
      return await this.db.transaction(async (m) => {
        // Same order as the ids are sorted, so two carts never deadlock.
        for (const id of d.orderIds) await lockFiscalOrder(m, d.companyId, id);
        await this.assertOn(m, d.companyId, d.connectionId);
        const free = await m.query<unknown[]>(
          `SELECT o.id FROM orders o
        LEFT JOIN order_fiscal_data f ON f.order_id=o.id AND f.company_id=o.company_id
            WHERE o.company_id=$1 AND o.id = ANY($2::uuid[]) AND o.sales_channel_connection_id=$3
              AND o.payment_status='PAID' AND o.status<>'CANCELED'
              AND COALESCE(f.fiscal_status,o.fiscal_status) IN ('NOT_ISSUED','PENDING','WAITING_MARKETPLACE','ERROR')`,
          [d.companyId, d.orderIds, d.connectionId],
        );
        if (free.length !== d.orderIds.length)
          throw new ConflictException(
            'A situação do pedido mudou. Nada foi enviado. Confira de novo.',
          );
        const [attempt] = await m.query<Array<{ id: string }>>(
          `INSERT INTO fiscal_issuance_attempts(company_id,sales_channel_connection_id,provider,total_amount,requested_by,correlation_id)
           VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
          [
            d.companyId,
            d.connectionId,
            d.provider,
            d.totalAmount,
            d.userId,
            d.correlationId,
          ],
        );
        await m.query(
          `INSERT INTO fiscal_issuance_attempt_orders(company_id,attempt_id,order_id)
           SELECT $1,$2,unnest($3::uuid[])`,
          [d.companyId, attempt.id, d.orderIds],
        );
        await this.events(m, d, 'ISSUE_REQUESTED', d.correlationId, null);
        return attempt.id;
      });
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '23505'
      )
        throw new ConflictException(ALREADY);
      throw error;
    }
  }

  /** Only a request still waiting for its answer can be closed by it. */
  private async close(
    d: {
      companyId: string;
      attemptId: string;
      orderIds: string[];
      userId: string;
    },
    answer: Exclude<IssuanceAnswer, { outcome: 'INVOICE' }>,
    correlationId: string,
  ) {
    const refused = answer.outcome === 'REFUSED';
    await this.db.transaction(async (m) => {
      const [closed] = await m.query<[unknown[], number]>(
        `UPDATE fiscal_issuance_attempts SET status=$3, error_code=$4, error_message=$5,
                finished_at=CASE WHEN $6 THEN now() END, updated_at=now()
          WHERE company_id=$1 AND id=$2 AND status='SENDING' RETURNING id`,
        [
          d.companyId,
          d.attemptId,
          answer.outcome,
          answer.code.slice(0, 80),
          answer.message.slice(0, 500),
          refused,
        ],
      );
      if (!closed.length) return;
      if (refused)
        await m.query(
          'UPDATE fiscal_issuance_attempt_orders SET active=false WHERE company_id=$1 AND attempt_id=$2',
          [d.companyId, d.attemptId],
        );
      await this.events(
        m,
        d,
        refused ? 'ISSUE_REFUSED' : 'ISSUE_UNCERTAIN',
        correlationId,
        { code: answer.code, message: answer.message },
      );
    });
  }

  private async events(
    m: EntityManager,
    d: { companyId: string; orderIds: string[]; userId: string },
    action: string,
    correlationId: string,
    details: Record<string, unknown> | null,
  ) {
    const repo = m.getRepository(FiscalDocumentEvent);
    await repo.save(
      d.orderIds.map((orderId) =>
        repo.create({
          companyId: d.companyId,
          orderId,
          fiscalDocumentId: null,
          source: FiscalSyncSource.ISSUANCE,
          action,
          previousStatus: null,
          newStatus: null,
          details,
          performedBy: d.userId,
          correlationId,
        }),
      ),
    );
  }

  /** Queries only; the periodic lookup continues from there. */
  private async followUp(companyId: string, orderIds: string[]) {
    for (const id of orderIds)
      await this.lookups
        ?.enqueue(companyId, id, FiscalSyncSource.RECONCILIATION, FOLLOW_UP_MS)
        .catch((error: unknown) =>
          this.log.warn({
            event: 'fiscal.issuance.follow_up_failed',
            companyId,
            orderId: id,
            error: error instanceof Error ? error.name : 'unknown',
          }),
        );
  }
}
