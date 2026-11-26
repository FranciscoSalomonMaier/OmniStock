import { MarketplaceOrderAdminController } from './marketplace-order-admin.controller';

describe('MarketplaceOrderAdminController.syncStatus', () => {
  const companyId = 'company';
  const accountId = 'account';
  const correlationId = 'correlation';
  const run = {
    id: 'run',
    name: 'RECONCILE_ACCOUNT',
    timestamp: 100,
    data: { companyId, marketplaceAccountId: accountId, correlationId },
    returnvalue: { count: 2, pages: 1 },
  };
  const imported = {
    data: { companyId, marketplaceAccountId: accountId, correlationId },
    returnvalue: { orderId: 'internal-order' },
  };
  const failed = {
    data: { companyId, marketplaceAccountId: accountId, correlationId },
    returnvalue: null,
  };
  it('separa enfileiramento de importação e falha final sem expor payload', async () => {
    const reconciliationJobs = {
      getJobs: jest.fn(([state]: string[]) =>
        Promise.resolve(state === 'completed' ? [run] : []),
      ),
    };
    const importJobs = {
      getJobs: jest.fn(([state]: string[]) =>
        Promise.resolve(
          state === 'completed'
            ? [imported]
            : state === 'failed'
              ? [failed]
              : [],
        ),
      ),
    };
    const controller = new MarketplaceOrderAdminController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { exists: jest.fn().mockResolvedValue(true) } as never,
      importJobs as never,
      reconciliationJobs as never,
    );
    const result = await controller.syncStatus(
      { companyId } as never,
      accountId,
    );
    expect(result).toEqual([
      expect.objectContaining({
        status: 'COMPLETED_WITH_FAILURES',
        found: 2,
        enqueued: 2,
        processed: 2,
        imported: 1,
        ignored: 0,
        failed: 1,
        attemptsExhausted: 1,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('token');
    expect(JSON.stringify(result)).not.toContain('buyer');
  });
  it('não chama uma busca vazia de importação concluída', async () => {
    const reconciliationJobs = {
      getJobs: jest.fn(([state]: string[]) =>
        Promise.resolve(
          state === 'completed'
            ? [{ ...run, returnvalue: { count: 0, pages: 1 } }]
            : [],
        ),
      ),
    };
    const controller = new MarketplaceOrderAdminController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { exists: jest.fn().mockResolvedValue(true) } as never,
      { getJobs: jest.fn().mockResolvedValue([]) } as never,
      reconciliationJobs as never,
    );
    const result = await controller.syncStatus(
      { companyId } as never,
      accountId,
    );
    expect(result[0]).toMatchObject({
      status: 'COMPLETED_EMPTY',
      found: 0,
      imported: 0,
    });
  });
});
