import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import { FiscalDocumentsService } from './fiscal-documents.service';
import { FiscalXmlService } from './fiscal-xml.service';
import {
  FetchInvoiceXmlJob,
  FISCAL_SYNC_QUEUE,
  FiscalSyncSource,
  FiscalXmlScheduler,
  SyncOrderInvoiceJob,
} from './fiscal-sync.jobs';

@Injectable()
export class FiscalSyncQueueService extends FiscalXmlScheduler {
  constructor(@InjectQueue(FISCAL_SYNC_QUEUE) private queue: Queue) {
    super();
  }
  /**
   * BullMQ ignores a new job whose id already exists, even when the old one
   * has failed for good. Dropping the failed one lets the lookup resume; a
   * waiting, delayed or running job is kept, so triggers still collapse.
   */
  private async dropFailed(jobId: string) {
    const job = await this.queue.getJob(jobId);
    if (job && (await job.isFailed())) await job.remove();
  }
  /** One pending XML retrieval per document. */
  async scheduleXml(
    companyId: string,
    documentId: string,
    source: FiscalSyncSource,
    delay = 0,
  ) {
    const data: FetchInvoiceXmlJob = {
      companyId,
      documentId,
      source,
      correlationId: randomUUID(),
    };
    const jobId = `fiscal-xml-${documentId}`;
    await this.dropFailed(jobId);
    return this.queue.add('FETCH_XML', data, {
      jobId,
      delay,
      attempts: 5,
      backoff: { type: 'exponential', delay: 60_000 },
      removeOnComplete: true,
      removeOnFail: { count: 1000 },
    });
  }
  /** One pending query per order: concurrent triggers collapse into it. */
  async enqueue(
    companyId: string,
    orderId: string,
    source: FiscalSyncSource,
    delay = 0,
  ) {
    const data: SyncOrderInvoiceJob = {
      companyId,
      orderId,
      source,
      correlationId: randomUUID(),
    };
    const jobId = `fiscal-sync-${orderId}`;
    await this.dropFailed(jobId);
    return this.queue.add('SYNC_ORDER', data, {
      jobId,
      delay,
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { count: 1000 },
    });
  }
}

export const FISCAL_SYNC_SCHEDULER = 'scheduled-fiscal-sync';

@Injectable()
export class FiscalSyncScheduleService implements OnModuleInit {
  constructor(
    @InjectQueue(FISCAL_SYNC_QUEUE) private queue: Queue,
    private config: ConfigService,
  ) {}
  async onModuleInit() {
    if (!(this.config.get<boolean>('FISCAL_SYNC_ENABLED') ?? true)) {
      // The scheduler lives in Redis and outlives the process: turning the
      // flag off must remove it, not just skip creating it.
      await this.queue.removeJobScheduler(FISCAL_SYNC_SCHEDULER);
      return;
    }
    await this.queue.upsertJobScheduler(
      FISCAL_SYNC_SCHEDULER,
      {
        pattern: this.config.get<string>('FISCAL_SYNC_CRON') ?? '*/15 * * * *',
      },
      {
        name: 'SCHEDULED_SCAN',
        data: {},
        opts: { removeOnComplete: { count: 100 } },
      },
    );
  }
}

@Processor(FISCAL_SYNC_QUEUE, { concurrency: 2 })
export class FiscalSyncProcessor extends WorkerHost {
  private readonly log = new Logger(FiscalSyncProcessor.name);
  constructor(
    private documents: FiscalDocumentsService,
    private xml: FiscalXmlService,
    private queue: FiscalSyncQueueService,
  ) {
    super();
  }
  async process(job: Job<SyncOrderInvoiceJob | FetchInvoiceXmlJob>) {
    if (job.name === 'FETCH_XML') {
      const d = job.data as FetchInvoiceXmlJob;
      const result = await this.xml.fetchAndStore(d.companyId, d.documentId, {
        source: d.source,
        correlationId: d.correlationId,
        throwRetryable: true,
      });
      this.log.log({
        event: 'fiscal.xml',
        correlationId: d.correlationId,
        companyId: d.companyId,
        documentId: d.documentId,
        outcome: result.outcome,
        errorCode: result.error?.code ?? null,
      });
      return { outcome: result.outcome };
    }
    if (job.name === 'SCHEDULED_SCAN') {
      const outbox = await this.documents.takeBillingOutbox(100);
      for (const r of outbox)
        await this.queue.enqueue(
          r.companyId,
          r.orderId,
          FiscalSyncSource.BILLING_OUTBOX,
        );
      const due = await this.documents.reconciliationCandidates(200);
      for (const r of due)
        await this.queue.enqueue(
          r.companyId,
          r.orderId,
          FiscalSyncSource.RECONCILIATION,
        );
      const xml = await this.xml.xmlCandidates(200);
      for (const r of xml)
        await this.queue.scheduleXml(
          r.companyId,
          r.documentId,
          FiscalSyncSource.RECONCILIATION,
        );
      return {
        outbox: outbox.length,
        reconciliation: due.length,
        xml: xml.length,
      };
    }
    const d = job.data as SyncOrderInvoiceJob;
    const result = await this.documents.syncOrder(d.companyId, d.orderId, {
      source: d.source,
      correlationId: d.correlationId,
      throwRetryable: true,
    });
    // Identifiers only: no document numbers, keys or buyer data in logs.
    this.log.log({
      event: 'fiscal.sync',
      correlationId: d.correlationId,
      companyId: d.companyId,
      orderId: d.orderId,
      source: d.source,
      outcome: result.outcome,
      fiscalStatus: result.fiscalStatus,
      errorCode: result.error?.code ?? null,
    });
    return { outcome: result.outcome };
  }
}
