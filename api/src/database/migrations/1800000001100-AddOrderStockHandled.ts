import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * One automatic stock attempt per order. `stock_handled` turns true on the
 * first processing of a paid order, whatever the outcome (deducted, missing
 * stock or missing product link). Later automatic processing (webhooks,
 * reconciliation, delivery updates) never deducts again; only a manual
 * "Tentar baixa"/"Reprocessar" does.
 *
 * Every order that exists when this runs is treated as already handled: old
 * pending sales must not consume stock that was later entered (or equalized
 * with the marketplace) without them.
 */
export class AddOrderStockHandled1800000001100 implements MigrationInterface {
  name = 'AddOrderStockHandled1800000001100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE orders ADD COLUMN stock_handled boolean NOT NULL DEFAULT false`,
    );
    await q.query(`UPDATE orders SET stock_handled = true`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE orders DROP COLUMN stock_handled`);
  }
}
