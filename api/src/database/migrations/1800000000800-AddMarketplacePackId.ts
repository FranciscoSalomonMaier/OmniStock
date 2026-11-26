import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMarketplacePackId1800000000800 implements MigrationInterface {
  name = 'AddMarketplacePackId1800000000800';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      'ALTER TABLE "marketplace_order_imports" ADD COLUMN "marketplace_pack_id" varchar(80) NULL',
    );
    await q.query(
      'ALTER TABLE "orders" ADD COLUMN "marketplace_pack_id" varchar(80) NULL',
    );
    await q.query(
      'CREATE INDEX "idx_marketplace_import_pack" ON "marketplace_order_imports" ("company_id", "connection_id", "marketplace_pack_id") WHERE "marketplace_pack_id" IS NOT NULL',
    );
    await q.query(
      'CREATE INDEX "idx_orders_marketplace_pack" ON "orders" ("company_id", "sales_channel_connection_id", "marketplace_pack_id") WHERE "marketplace_pack_id" IS NOT NULL',
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX "idx_orders_marketplace_pack"');
    await q.query('DROP INDEX "idx_marketplace_import_pack"');
    await q.query('ALTER TABLE "orders" DROP COLUMN "marketplace_pack_id"');
    await q.query(
      'ALTER TABLE "marketplace_order_imports" DROP COLUMN "marketplace_pack_id"',
    );
  }
}
