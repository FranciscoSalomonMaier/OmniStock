import dataSource from './data-source';
import { BundlesCompositionService } from '../product_bundles/bundles-composition/bundles-composition.service';
import { InventoryService } from '../inventory/inventory.service';
import { InventoryBalance } from '../inventory/entities/inventory-balance.entity';
import { InventoryMovement } from '../inventory/entities/inventory-movement.entity';
import { InventoryReservation } from '../inventory/entities/inventory-reservation.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderProcessingService } from '../orders/order-processing.service';

type Candidate = {
  id: string;
  status: string;
  payment_status: string;
  processing_status: string;
};
type Component = {
  item_id: string;
  product_id: string;
  quantity: string;
  reservation_status: string | null;
  reservation_quantity: string | null;
  sale_quantity: string | null;
};

async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) => args[args.indexOf(name) + 1];
  const companyId = value('--company-id');
  const orderId = args.includes('--order-id') ? value('--order-id') : null;
  const apply = args.includes('--apply');
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    !uuid.test(companyId ?? '') ||
    (args.includes('--order-id') && !uuid.test(orderId ?? ''))
  )
    throw new Error('Use --company-id UUID [--order-id UUID] [--apply].');
  await dataSource.initialize();
  try {
    const candidates: Candidate[] = await dataSource.query(
      `SELECT DISTINCT o.id, o.status, o.payment_status, o.processing_status
       FROM orders o JOIN order_items i ON i.company_id=o.company_id AND i.order_id=o.id
       JOIN inventory_reservations r ON r.company_id=o.company_id
         AND r.reference_type='ORDER' AND r.reference_id='ORDER_ITEM:' || i.id
       WHERE o.company_id=$1 AND r.status='ACTIVE' AND ($2::uuid IS NULL OR o.id=$2::uuid)
       ORDER BY o.id`,
      [companyId, orderId],
    );
    const bundles = new BundlesCompositionService(dataSource);
    const inventory = new InventoryService(
      dataSource,
      dataSource.getRepository(InventoryBalance),
      dataSource.getRepository(InventoryMovement),
      dataSource.getRepository(InventoryReservation),
      bundles,
    );
    const processor = new OrderProcessingService(
      dataSource.getRepository(Order),
      inventory,
      bundles,
      dataSource,
    );
    let eligible = 0;
    let completed = 0;
    let skipped = 0;
    for (const order of candidates) {
      const components: Component[] = await dataSource.query(
        `SELECT i.id AS item_id, c.component_product_id AS product_id,
                c.quantity_consumed AS quantity, r.status AS reservation_status,
                r.quantity AS reservation_quantity, sale.quantity AS sale_quantity
         FROM order_items i
         LEFT JOIN order_item_components c ON c.company_id=i.company_id AND c.order_item_id=i.id
         LEFT JOIN inventory_reservations r ON r.company_id=i.company_id
           AND r.product_id=c.component_product_id AND r.reference_type='ORDER'
           AND r.reference_id='ORDER_ITEM:' || i.id
         LEFT JOIN inventory_movements sale ON sale.company_id=i.company_id
           AND sale.product_id=c.component_product_id AND sale.reference_type='ORDER'
           AND sale.reference_id='ORDER_ITEM:' || i.id AND sale.type='SALE_COMPLETED'
         WHERE i.company_id=$1 AND i.order_id=$2`,
        [companyId, order.id],
      );
      const valid =
        order.status !== 'CANCELED' &&
        order.payment_status === 'PAID' &&
        order.processing_status === 'READY_FOR_BILLING' &&
        components.length > 0 &&
        components.every(
          (c) =>
            c.product_id &&
            c.reservation_quantity === c.quantity &&
            ((c.reservation_status === 'ACTIVE' && c.sale_quantity === null) ||
              (c.reservation_status === 'COMPLETED' &&
                c.sale_quantity === c.quantity)),
        );
      if (!valid) {
        skipped++;
        process.stdout.write(
          `SKIP ${order.id}: review state or component snapshot\n`,
        );
        continue;
      }
      eligible++;
      process.stdout.write(`${apply ? 'APPLY' : 'READY'} ${order.id}\n`);
      if (!apply) continue;
      try {
        await processor.completeReservations(companyId, order.id, null);
        completed++;
      } catch (error) {
        skipped++;
        process.stderr.write(
          `FAILED ${order.id}: ${error instanceof Error ? error.message : 'unknown error'}\n`,
        );
      }
    }
    process.stdout.write(
      `Candidates=${candidates.length} eligible=${eligible} completed=${completed} skipped=${skipped} mode=${apply ? 'apply' : 'dry-run'}\n`,
    );
    if (apply && skipped) process.exitCode = 1;
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exitCode = 1;
});
