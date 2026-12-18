import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { FiscalStatus } from '../../orders/enums/order.enums';

export enum FiscalDocumentOrigin {
  /** Issued by the marketplace's own invoicing tool. */
  MARKETPLACE = 'MARKETPLACE',
  /** Issued outside the marketplace (future external provider or upload). */
  EXTERNAL = 'EXTERNAL',
}

/** SEFAZ environment of the invoice; homologation has no fiscal value. */
export enum FiscalEnvironment {
  PRODUCTION = 'PRODUCTION',
  HOMOLOGATION = 'HOMOLOGATION',
  UNKNOWN = 'UNKNOWN',
}

@Entity('fiscal_documents')
export class FiscalDocument {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @Column({ name: 'sales_channel_connection_id', type: 'uuid' })
  salesChannelConnectionId: string;
  @Column({ type: 'varchar', length: 60 }) provider: string;
  @Column({ type: 'varchar', length: 20 }) origin: FiscalDocumentOrigin;
  @Column({ name: 'external_invoice_id', type: 'varchar', length: 80 })
  externalInvoiceId: string;
  @Column({
    name: 'transaction_type',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  transactionType: string | null;
  @Column({ type: 'enum', enum: FiscalStatus, enumName: 'fiscal_status_enum' })
  status: FiscalStatus;
  @Column({ type: 'varchar', length: 20, default: FiscalEnvironment.UNKNOWN })
  environment: FiscalEnvironment;
  @Column({
    name: 'external_status',
    type: 'varchar',
    length: 60,
    nullable: true,
  })
  externalStatus: string | null;
  @Column({
    name: 'invoice_number',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  invoiceNumber: string | null;
  @Column({
    name: 'invoice_series',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  invoiceSeries: string | null;
  @Column({ name: 'access_key', type: 'varchar', length: 44, nullable: true })
  accessKey: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) protocol:
    string | null;
  @Column({ name: 'issued_at', type: 'timestamptz', nullable: true })
  issuedAt: Date | null;
  @Column({ name: 'authorized_at', type: 'timestamptz', nullable: true })
  authorizedAt: Date | null;
  @Column({ name: 'canceled_at', type: 'timestamptz', nullable: true })
  canceledAt: Date | null;
  @Column({ name: 'xml_available', default: false }) xmlAvailable: boolean;
  @Column({
    name: 'xml_storage_key',
    type: 'varchar',
    length: 300,
    nullable: true,
  })
  xmlStorageKey: string | null;
  @Column({ name: 'xml_sha256', type: 'varchar', length: 64, nullable: true })
  xmlSha256: string | null;
  @Column({
    name: 'last_error_code',
    type: 'varchar',
    length: 80,
    nullable: true,
  })
  lastErrorCode: string | null;
  @Column({
    name: 'last_error_message',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  lastErrorMessage: string | null;
  @Column({ name: 'last_checked_at', type: 'timestamptz', nullable: true })
  lastCheckedAt: Date | null;
  @Column({ type: 'integer', default: 1 }) version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('fiscal_document_orders')
export class FiscalDocumentOrder {
  @PrimaryColumn({ name: 'fiscal_document_id', type: 'uuid' })
  fiscalDocumentId: string;
  @PrimaryColumn({ name: 'order_id', type: 'uuid' }) orderId: string;
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('fiscal_document_events')
export class FiscalDocumentEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @Column({ name: 'fiscal_document_id', type: 'uuid', nullable: true })
  fiscalDocumentId: string | null;
  @Column({ name: 'order_id', type: 'uuid', nullable: true }) orderId:
    string | null;
  @Column({ type: 'varchar', length: 30 }) source: string;
  @Column({ type: 'varchar', length: 40 }) action: string;
  @Column({
    name: 'previous_status',
    type: 'enum',
    enum: FiscalStatus,
    enumName: 'fiscal_status_enum',
    nullable: true,
  })
  previousStatus: FiscalStatus | null;
  @Column({
    name: 'new_status',
    type: 'enum',
    enum: FiscalStatus,
    enumName: 'fiscal_status_enum',
    nullable: true,
  })
  newStatus: FiscalStatus | null;
  @Column({ type: 'jsonb', nullable: true }) details: Record<
    string,
    unknown
  > | null;
  @Column({ name: 'performed_by', type: 'uuid', nullable: true })
  performedBy: string | null;
  @Column({ name: 'correlation_id', type: 'uuid' }) correlationId: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
