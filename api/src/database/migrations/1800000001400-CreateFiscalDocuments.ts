import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fiscal documents (NF-e) found at the marketplace, their link to orders
 * (one invoice may cover several orders of a cart) and their event history.
 * Additive only: order_fiscal_data gains nullable columns.
 */
export class CreateFiscalDocuments1800000001400 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE fiscal_documents(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sales_channel_connection_id uuid NOT NULL REFERENCES sales_channel_connections(id),
  provider varchar(60) NOT NULL,
  origin varchar(20) NOT NULL CHECK(origin IN ('MARKETPLACE','EXTERNAL')),
  external_invoice_id varchar(80) NOT NULL,
  transaction_type varchar(40),
  status fiscal_status_enum NOT NULL,
  environment varchar(20) NOT NULL DEFAULT 'UNKNOWN' CHECK(environment IN ('PRODUCTION','HOMOLOGATION','UNKNOWN')),
  external_status varchar(60),
  invoice_number varchar(30),
  invoice_series varchar(10),
  access_key varchar(44) CHECK(access_key IS NULL OR access_key ~ '^[0-9]{44}$'),
  protocol varchar(60),
  issued_at timestamptz,
  authorized_at timestamptz,
  canceled_at timestamptz,
  xml_available boolean NOT NULL DEFAULT false,
  xml_storage_key varchar(300),
  xml_sha256 varchar(64),
  last_error_code varchar(80),
  last_error_message varchar(500),
  last_checked_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_fiscal_documents_external UNIQUE(company_id, provider, external_invoice_id),
  CONSTRAINT uq_fiscal_documents_company_id UNIQUE(company_id, id)
);
CREATE UNIQUE INDEX uq_fiscal_documents_access_key ON fiscal_documents(company_id, access_key) WHERE access_key IS NOT NULL;
CREATE INDEX idx_fiscal_documents_company_status ON fiscal_documents(company_id, status, created_at DESC);
CREATE TABLE fiscal_document_orders(
  company_id uuid NOT NULL,
  fiscal_document_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(fiscal_document_id, order_id),
  FOREIGN KEY(company_id, fiscal_document_id) REFERENCES fiscal_documents(company_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_fiscal_document_orders_order ON fiscal_document_orders(company_id, order_id);
CREATE TABLE fiscal_document_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  fiscal_document_id uuid REFERENCES fiscal_documents(id) ON DELETE SET NULL,
  order_id uuid REFERENCES orders(id),
  source varchar(30) NOT NULL,
  action varchar(40) NOT NULL,
  previous_status fiscal_status_enum,
  new_status fiscal_status_enum,
  details jsonb,
  performed_by uuid REFERENCES users(id),
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_fiscal_document_events_order ON fiscal_document_events(company_id, order_id, created_at DESC);
CREATE INDEX idx_fiscal_document_events_document ON fiscal_document_events(company_id, fiscal_document_id, created_at DESC);
ALTER TABLE order_fiscal_data
  ADD COLUMN last_checked_at timestamptz,
  ADD COLUMN last_error_code varchar(80),
  ADD COLUMN last_error_message varchar(500);`);
  }
  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE order_fiscal_data DROP COLUMN last_error_message, DROP COLUMN last_error_code, DROP COLUMN last_checked_at;
DROP TABLE fiscal_document_events;
DROP TABLE fiscal_document_orders;
DROP TABLE fiscal_documents;`);
  }
}
