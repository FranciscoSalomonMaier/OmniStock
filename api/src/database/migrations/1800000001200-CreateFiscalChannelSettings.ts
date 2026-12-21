import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fiscal settings per marketplace connection. Additive only: no existing
 * table or row is changed. The invoicing status is what the seller declares
 * about the marketplace's own invoicing tool; Omni does not store digital
 * certificates or passwords.
 */
export class CreateFiscalChannelSettings1800000001200 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE fiscal_channel_settings(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sales_channel_connection_id uuid NOT NULL REFERENCES sales_channel_connections(id) ON DELETE CASCADE,
  provider varchar(60) NOT NULL,
  invoicing_status varchar(20) NOT NULL DEFAULT 'UNKNOWN' CHECK(invoicing_status IN ('UNKNOWN','ENABLED','NOT_ENABLED')),
  notes varchar(500),
  declared_at timestamptz,
  declared_by uuid REFERENCES users(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_fiscal_channel_connection UNIQUE(sales_channel_connection_id)
);
CREATE INDEX idx_fiscal_channel_settings_company ON fiscal_channel_settings(company_id);`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE fiscal_channel_settings');
  }
}
