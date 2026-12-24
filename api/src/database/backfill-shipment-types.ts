import { Queue } from 'bullmq';
import db from './data-source';
import { parseBackfillArgs } from '../fiscal/fiscal-backfill';
import { MARKETPLACE_ORDER_IMPORT_QUEUE } from '../marketplace-connectors/orders/marketplace-order.jobs';
import {
  enqueueShipmentTypes,
  ordersWithoutShipmentType,
  paidOrdersByShipmentType,
} from '../marketplace-connectors/orders/shipment-type-backfill';

const LABELS: Record<string, string> = {
  fulfillment: 'Full',
  drop_off: 'Agência',
  xd_drop_off: 'Agência (Places)',
  cross_docking: 'Coleta',
  xd_same_day: 'Coleta rápida',
  self_service: 'Flex',
  UNKNOWN: 'Ainda não identificado',
  NO_SHIPMENT: 'Sem envio no Omni',
};

/**
 * Counts paid orders by shipment type and, with --apply, enqueues the reads
 * that fill the unknown ones. Read-only at the marketplace; the running API
 * processes the queue. Without --apply it only reports.
 */
async function main() {
  const { apply, connectionId } = parseBackfillArgs(process.argv.slice(2));
  const print = (line = '') => process.stdout.write(`${line}\n`);
  await db.initialize();
  try {
    print('Pedidos pagos por conta e tipo de envio (total | últimos 30 dias):');
    for (const r of await paidOrdersByShipmentType(db, connectionId))
      print(
        `  ${r.account} | ${LABELS[r.type] ?? r.type} | ${r.total} | ${r.last30}`,
      );
    const orders = await ordersWithoutShipmentType(db, connectionId);
    print();
    print(`Pedidos a identificar: ${orders.length}`);
    if (!apply) {
      print();
      print('Nada foi alterado. Para identificar, rode de novo com --apply.');
      return;
    }
    if (!orders.length) return;
    const queue = new Queue(MARKETPLACE_ORDER_IMPORT_QUEUE, {
      connection: {
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT),
      },
    });
    try {
      await enqueueShipmentTypes(queue, orders);
    } finally {
      await queue.close();
    }
    print();
    print(
      `${orders.length} consultas na fila, uma por segundo: cerca de ${Math.ceil(orders.length / 60)} min.`,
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
