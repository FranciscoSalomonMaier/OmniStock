import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds WAITING_MARKETPLACE: no invoice exists yet and the marketplace (or the
 * seller in its panel) has to act. Additive; no row is changed.
 */
export class AddWaitingMarketplaceFiscalStatus1800000001300 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      `ALTER TYPE fiscal_status_enum ADD VALUE IF NOT EXISTS 'WAITING_MARKETPLACE' AFTER 'PENDING'`,
    );
  }
  async down(q: QueryRunner) {
    // PostgreSQL cannot drop an enum value. Rows using it go back to PENDING;
    // the unused label stays and is harmless for the previous code.
    await q.query(
      `UPDATE orders SET fiscal_status='PENDING' WHERE fiscal_status='WAITING_MARKETPLACE'`,
    );
    await q.query(
      `UPDATE order_fiscal_data SET fiscal_status='PENDING' WHERE fiscal_status='WAITING_MARKETPLACE'`,
    );
  }
}
