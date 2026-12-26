import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Invoice requests made by Omni (one row per request, sent at most once) and
 * the per-account switch, off by default. Additive only.
 */
export class CreateFiscalIssuance1800000001600 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE fiscal_channel_settings
  ADD COLUMN issuance_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE fiscal_issuance_attempts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sales_channel_connection_id uuid NOT NULL REFERENCES sales_channel_connections(id),
  provider varchar(60) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'SENDING'
    CHECK(status IN ('SENDING','PROCESSING','UNCERTAIN','AUTHORIZED','REJECTED','REFUSED')),
  total_amount numeric(15,2) NOT NULL,
  external_invoice_id varchar(80),
  error_code varchar(80),
  error_message varchar(500),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  correlation_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_fiscal_issuance_attempts_company_id UNIQUE(company_id, id)
);
CREATE TABLE fiscal_issuance_attempt_orders(
  company_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(attempt_id, order_id),
  FOREIGN KEY(company_id, attempt_id) REFERENCES fiscal_issuance_attempts(company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_fiscal_issuance_active_order ON fiscal_issuance_attempt_orders(order_id) WHERE active;
CREATE INDEX idx_fiscal_issuance_orders_order ON fiscal_issuance_attempt_orders(company_id, order_id);`);
  }
  async down(q: QueryRunner) {
    await q.query(`DROP TABLE fiscal_issuance_attempt_orders;
DROP TABLE fiscal_issuance_attempts;
ALTER TABLE fiscal_channel_settings DROP COLUMN issuance_enabled;`);
  }
}
