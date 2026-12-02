import { MigrationInterface, QueryRunner } from 'typeorm';

export class UniqueOrderSaleMovement1800000000900 implements MigrationInterface {
  name = 'UniqueOrderSaleMovement1800000000900';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE UNIQUE INDEX "UQ_order_sale_component" ON "inventory_movements" ("company_id", "product_id", "reference_id") WHERE "type" = 'SALE_COMPLETED' AND "reference_type" = 'ORDER' AND "reference_id" IS NOT NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX "UQ_order_sale_component"');
  }
}
