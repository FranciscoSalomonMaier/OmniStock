import { MarketplaceWebhookService } from '../webhooks/marketplace-webhook.service';
import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CompanyRole } from '../../common/enums/company-role.enum';
import { CompanyRoles } from '../../companies/decorators/company-roles.decorator';
import { CurrentMembership } from '../../companies/decorators/current-membership.decorator';
import { CompanyMember } from '../../companies/entities/company-member.entity';
import { CompanyGuard } from '../../companies/guards/company.guard';
import { CompanyRolesGuard } from '../../companies/guards/company-roles.guard';
import { MarketplaceWebhookEvent } from '../../orders/entities/marketplace-webhook-event.entity';
import { Order } from '../../orders/entities/order.entity';
import { SalesChannelConnection } from '../../sales-channels/entities/sales-channel-connection.entity';
import {
  MARKETPLACE_ORDER_IMPORT_QUEUE,
  MARKETPLACE_ORDER_RECONCILIATION_QUEUE,
  ReconcileMarketplaceOrdersJob,
} from './marketplace-order.jobs';
import { MarketplaceOrderQueueService } from './marketplace-order-queue.service';
@ApiTags('Marketplace order processing')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Company-Id', required: true })
@UseGuards(JwtAuthGuard, CompanyGuard, CompanyRolesGuard)
@Controller()
export class MarketplaceOrderAdminController {
  constructor(
    @InjectRepository(Order) private orders: Repository<Order>,
    @InjectRepository(MarketplaceWebhookEvent)
    private events: Repository<MarketplaceWebhookEvent>,
    private queue: MarketplaceOrderQueueService,
    private webhooks: MarketplaceWebhookService,
    @InjectRepository(SalesChannelConnection)
    private connections: Repository<SalesChannelConnection>,
    @InjectQueue(MARKETPLACE_ORDER_IMPORT_QUEUE)
    private importJobs: Queue,
    @InjectQueue(MARKETPLACE_ORDER_RECONCILIATION_QUEUE)
    private reconciliationJobs: Queue,
  ) {}
  @Get('marketplace-accounts/:id/order-sync-status')
  async syncStatus(
    @CurrentMembership() m: CompanyMember,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    if (
      !(await this.connections.exists({
        where: { id, companyId: m.companyId },
      }))
    )
      throw new NotFoundException('Conexão não encontrada.');
    const states = [
      'completed',
      'failed',
      'active',
      'waiting',
      'delayed',
    ] as const;
    const [runs, imports] = await Promise.all([
      Promise.all(
        states.map(async (state) =>
          (await this.reconciliationJobs.getJobs([state], 0, 199)).map(
            (job) => ({ job, state }),
          ),
        ),
      ),
      Promise.all(
        states.map(async (state) =>
          (await this.importJobs.getJobs([state], 0, 999)).map((job) => ({
            job,
            state,
          })),
        ),
      ),
    ]);
    const matchingRuns = runs
      .flat()
      .filter(
        ({ job }) =>
          job.name === 'RECONCILE_ACCOUNT' &&
          (job.data as ReconcileMarketplaceOrdersJob).companyId ===
            m.companyId &&
          (job.data as ReconcileMarketplaceOrdersJob).marketplaceAccountId ===
            id,
      )
      .sort((a, b) => b.job.timestamp - a.job.timestamp)
      .slice(0, 20);
    return matchingRuns.map(({ job, state }) => {
      const count = Number(
        (job.returnvalue as { count?: number } | null)?.count ?? 0,
      );
      const related = imports
        .flat()
        .filter(
          ({ job: child }) =>
            (child.data as ReconcileMarketplaceOrdersJob).companyId ===
              m.companyId &&
            (child.data as ReconcileMarketplaceOrdersJob)
              .marketplaceAccountId === id &&
            (child.data as ReconcileMarketplaceOrdersJob).correlationId ===
              (job.data as ReconcileMarketplaceOrdersJob).correlationId,
        );
      const processed = related.filter(
        ({ state }) => state === 'completed' || state === 'failed',
      ).length;
      const imported = related.filter(
        ({ state, job: child }) =>
          state === 'completed' &&
          Boolean((child.returnvalue as { orderId?: string } | null)?.orderId),
      ).length;
      const ignored = related.filter(
        ({ state, job: child }) =>
          state === 'completed' &&
          Boolean((child.returnvalue as { skipped?: boolean } | null)?.skipped),
      ).length;
      const failed = related.filter(({ state }) => state === 'failed').length;
      const status =
        state === 'failed'
          ? 'FAILED'
          : state !== 'completed'
            ? 'SEARCHING'
            : count === 0
              ? 'COMPLETED_EMPTY'
              : related.length < count
                ? 'HISTORY_INCOMPLETE'
                : processed < count
                  ? 'PROCESSING'
                  : failed
                    ? 'COMPLETED_WITH_FAILURES'
                    : 'COMPLETED';
      return {
        jobId: String(job.id),
        createdAt: new Date(job.timestamp).toISOString(),
        status,
        found: count,
        enqueued: count,
        processed,
        imported,
        ignored,
        failed,
        attemptsExhausted: failed,
      };
    });
  }
  @Get('marketplace-webhook-events') list(
    @CurrentMembership() m: CompanyMember,
    @Query('status') status?: string,
  ) {
    return this.events
      .createQueryBuilder('e')
      .where('e.company_id=:companyId', { companyId: m.companyId })
      .andWhere(status ? 'e.status=:status' : '1=1', { status })
      .orderBy('e.received_at', 'DESC')
      .take(100)
      .getMany();
  }
  @Post('marketplace-webhook-events/:id/retry')
  @CompanyRoles(CompanyRole.ADMIN, CompanyRole.MANAGER, CompanyRole.SUPPORT)
  async retry(
    @CurrentMembership() m: CompanyMember,
    @CurrentUser() u: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.action(m.companyId, id, u.id, 'retry');
  }

  @Post('marketplace-accounts/:id/sync-orders')
  @CompanyRoles(CompanyRole.ADMIN, CompanyRole.MANAGER)
  sync(
    @CurrentMembership() m: CompanyMember,
    @CurrentUser() u: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.queue.enqueueReconciliation(m.companyId, id, u.id);
  }
  @Post('orders/:id/reprocess')
  @CompanyRoles(CompanyRole.ADMIN, CompanyRole.MANAGER, CompanyRole.SUPPORT)
  async reprocess(
    @CurrentMembership() m: CompanyMember,
    @CurrentUser() u: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const o = await this.orders.findOneBy({ id, companyId: m.companyId });
    if (!o?.salesChannelConnectionId || !o.externalOrderId)
      throw new NotFoundException('Pedido externo não encontrado.');
    return this.queue.enqueueOrder(
      m.companyId,
      o.salesChannelConnectionId,
      o.externalOrderId,
      'MANUAL',
      { requestedByUserId: u.id },
    );
  }
  // Keep the former URL for clients already open during the rollout.
  @Post([
    'orders/:id/retry-stock-deduction',
    'orders/:id/retry-stock-reservation',
  ])
  @CompanyRoles(CompanyRole.ADMIN, CompanyRole.MANAGER, CompanyRole.STOCKIST)
  async retryStock(
    @CurrentMembership() m: CompanyMember,
    @CurrentUser() u: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reprocess(m, u, id);
  }
}
