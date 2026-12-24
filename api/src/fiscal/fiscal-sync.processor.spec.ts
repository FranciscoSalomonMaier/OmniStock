import type { Queue } from 'bullmq';
import { MarketplaceConnectorError } from '../marketplace-connectors/core/marketplace-errors';
import { FiscalSyncSource } from './fiscal-sync.jobs';
import { ConfigService } from '@nestjs/config';
import {
  FISCAL_SYNC_SCHEDULER,
  FiscalSyncProcessor,
  FiscalSyncQueueService,
  FiscalSyncScheduleService,
} from './fiscal-sync.processor';
import type { FiscalDocumentsService } from './fiscal-documents.service';
import type { FiscalXmlService } from './fiscal-xml.service';

type AnyJob = Parameters<FiscalSyncProcessor['process']>[0];
const job = (name: string, data: Record<string, unknown> = {}) =>
  ({ name, data }) as unknown as AnyJob;

describe('fiscal sync queue', () => {
  const add = jest.fn<Promise<object>, [string, object, object]>();
  add.mockResolvedValue({});
  const getJob = jest.fn();
  const queue = new FiscalSyncQueueService({
    add,
    getJob,
  } as unknown as Queue);
  const documents = {
    takeBillingOutbox: jest.fn(),
    reconciliationCandidates: jest.fn(),
    syncOrder: jest.fn(),
  };
  const xml = { xmlCandidates: jest.fn(), fetchAndStore: jest.fn() };
  const processor = new FiscalSyncProcessor(
    documents as unknown as FiscalDocumentsService,
    xml as unknown as FiscalXmlService,
    queue,
  );
  beforeEach(() => jest.clearAllMocks());

  it('collapses jobs per order and per document, with retries', async () => {
    await queue.enqueue('c1', 'o1', FiscalSyncSource.MANUAL);
    await queue.scheduleXml('c1', 'd1', FiscalSyncSource.RECONCILIATION);
    expect(add.mock.calls[0][0]).toBe('SYNC_ORDER');
    expect(add.mock.calls[0][2]).toMatchObject({
      jobId: 'fiscal-sync-o1',
      attempts: 5,
    });
    expect(add.mock.calls[1][0]).toBe('FETCH_XML');
    expect(add.mock.calls[1][1]).toMatchObject({
      companyId: 'c1',
      documentId: 'd1',
    });
    expect(add.mock.calls[1][2]).toMatchObject({
      jobId: 'fiscal-xml-d1',
      attempts: 5,
    });
  });

  it('replaces a job that failed for good and keeps a pending one', async () => {
    const remove = jest.fn();
    getJob.mockResolvedValueOnce({ isFailed: () => true, remove });
    await queue.enqueue('c1', 'o1', FiscalSyncSource.RECONCILIATION);
    expect(getJob).toHaveBeenCalledWith('fiscal-sync-o1');
    expect(remove).toHaveBeenCalledTimes(1);
    getJob.mockResolvedValueOnce({ isFailed: () => false, remove });
    await queue.scheduleXml('c1', 'd1', FiscalSyncSource.RECONCILIATION);
    expect(getJob).toHaveBeenCalledWith('fiscal-xml-d1');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('periodic scan feeds outbox, reconciliation and pending XML', async () => {
    documents.takeBillingOutbox.mockResolvedValue([
      { id: 'b1', companyId: 'c1', orderId: 'o1' },
    ]);
    documents.reconciliationCandidates.mockResolvedValue([
      { companyId: 'c1', orderId: 'o2' },
      { companyId: 'c2', orderId: 'o3' },
    ]);
    xml.xmlCandidates.mockResolvedValue([
      { companyId: 'c1', documentId: 'd1' },
    ]);
    const r = await processor.process(job('SCHEDULED_SCAN'));
    expect(r).toEqual({ outbox: 1, reconciliation: 2, xml: 1 });
    expect(add.mock.calls.map((c) => c[0])).toEqual([
      'SYNC_ORDER',
      'SYNC_ORDER',
      'SYNC_ORDER',
      'FETCH_XML',
    ]);
    expect(add.mock.calls[0][1]).toMatchObject({
      source: FiscalSyncSource.BILLING_OUTBOX,
    });
  });

  it('runs queries and XML retrieval in retry mode', async () => {
    documents.syncOrder.mockResolvedValue({
      outcome: 'FOUND',
      fiscalStatus: 'AUTHORIZED',
      error: null,
    });
    await processor.process(
      job('SYNC_ORDER', {
        companyId: 'c1',
        orderId: 'o1',
        source: FiscalSyncSource.RECONCILIATION,
        correlationId: 'x',
      }),
    );
    expect(documents.syncOrder).toHaveBeenCalledWith('c1', 'o1', {
      source: FiscalSyncSource.RECONCILIATION,
      correlationId: 'x',
      throwRetryable: true,
    });
    xml.fetchAndStore.mockRejectedValue(
      new MarketplaceConnectorError('RATE_LIMITED', 'limite', true, 429),
    );
    await expect(
      processor.process(
        job('FETCH_XML', {
          companyId: 'c1',
          documentId: 'd1',
          source: FiscalSyncSource.RECONCILIATION,
          correlationId: 'y',
        }),
      ),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(xml.fetchAndStore).toHaveBeenCalledWith('c1', 'd1', {
      source: FiscalSyncSource.RECONCILIATION,
      correlationId: 'y',
      throwRetryable: true,
    });
  });
});

describe('fiscal sync schedule', () => {
  const make = (enabled: boolean | undefined) => {
    const queue = {
      upsertJobScheduler: jest.fn().mockResolvedValue({}),
      removeJobScheduler: jest.fn().mockResolvedValue(true),
    };
    const config = new ConfigService(
      enabled === undefined ? {} : { FISCAL_SYNC_ENABLED: enabled },
    );
    return {
      queue,
      service: new FiscalSyncScheduleService(queue as unknown as Queue, config),
    };
  };
  it('creates the scheduler when enabled (default)', async () => {
    const { queue, service } = make(undefined);
    await service.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      FISCAL_SYNC_SCHEDULER,
      expect.anything(),
      expect.anything(),
    );
    expect(queue.removeJobScheduler).not.toHaveBeenCalled();
  });
  it('removes an existing scheduler when disabled', async () => {
    const { queue, service } = make(false);
    await service.onModuleInit();
    expect(queue.removeJobScheduler).toHaveBeenCalledWith(
      FISCAL_SYNC_SCHEDULER,
    );
    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
  });
});
