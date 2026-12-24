import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import db from './data-source';
import {
  enqueueBackfill,
  oldInvoicesWithoutXml,
  oldOrdersByStatus,
  oldOrdersToQuery,
  parseBackfillArgs,
} from '../fiscal/fiscal-backfill';
import { FISCAL_SYNC_QUEUE } from '../fiscal/fiscal-sync.jobs';
import { FiscalProviderRegistry } from '../fiscal/providers/fiscal-provider.registry';
import { MercadoLivreFiscalProvider } from '../fiscal/providers/mercado-livre-fiscal.provider';
import { MercadoLivreApiClient } from '../marketplace-connectors/mercado-livre/mercado-livre-api.client';

/**
 * One-off lookup of the invoices of paid orders older than 30 days, which the
 * periodic reconciliation never covers. Read-only at the marketplace: it only
 * enqueues the same jobs the reconciliation uses, spread over time, and the
 * running API processes them. Without --apply it only reports.
 */
async function main() {
  const { apply, connectionId } = parseBackfillArgs(process.argv.slice(2));
  const print = (line = '') => process.stdout.write(`${line}\n`);
  const channels = new FiscalProviderRegistry(
    new MercadoLivreFiscalProvider(
      new MercadoLivreApiClient(new ConfigService()),
    ),
  ).invoiceQueryChannels();
  await db.initialize();
  try {
    print('Pedidos pagos com mais de 30 dias, por conta e situação fiscal:');
    for (const r of await oldOrdersByStatus(db, channels, connectionId))
      print(`  ${r.account} | ${r.status} | ${r.total}`);
    const orders = await oldOrdersToQuery(db, channels, connectionId);
    const documents = await oldInvoicesWithoutXml(db, channels, connectionId);
    print();
    print(`Pedidos a consultar: ${orders.length}`);
    const accounts = new Map<string, { account: string; total: number }>();
    for (const o of orders) {
      const row = accounts.get(o.connectionId);
      if (row) row.total++;
      else accounts.set(o.connectionId, { account: o.account, total: 1 });
    }
    for (const [id, a] of accounts) print(`  ${a.account} (${id}): ${a.total}`);
    print(`Notas autorizadas sem XML guardado: ${documents.length}`);
    const total = orders.length + documents.length;
    if (!apply) {
      print();
      print('Nada foi alterado. Para buscar, rode de novo com --apply.');
      return;
    }
    if (!total) return;
    const queue = new Queue(FISCAL_SYNC_QUEUE, {
      connection: {
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT),
      },
    });
    try {
      await enqueueBackfill(queue, orders, documents);
    } finally {
      await queue.close();
    }
    print();
    print(
      `${total} consultas na fila, uma por segundo: cerca de ${Math.ceil(total / 60)} min.`,
    );
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exitCode = 1;
});
