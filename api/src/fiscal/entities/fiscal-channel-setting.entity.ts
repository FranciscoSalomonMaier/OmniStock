import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum ChannelInvoicingStatus {
  UNKNOWN = 'UNKNOWN',
  ENABLED = 'ENABLED',
  NOT_ENABLED = 'NOT_ENABLED',
}

/** Fiscal settings of one marketplace connection, as declared by the seller. */
@Entity('fiscal_channel_settings')
export class FiscalChannelSetting {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @Column({ name: 'sales_channel_connection_id', type: 'uuid' })
  salesChannelConnectionId: string;
  @Column({ type: 'varchar', length: 60 }) provider: string;
  @Column({ name: 'invoicing_status', type: 'varchar', length: 20 })
  invoicingStatus: ChannelInvoicingStatus;
  /** Second switch of the issuance; the general one is in the server. */
  @Column({ name: 'issuance_enabled', type: 'boolean', default: false })
  issuanceEnabled: boolean;
  @Column({ type: 'varchar', length: 500, nullable: true }) notes:
    string | null;
  @Column({ name: 'declared_at', type: 'timestamptz', nullable: true })
  declaredAt: Date | null;
  @Column({ name: 'declared_by', type: 'uuid', nullable: true }) declaredBy:
    string | null;
  @Column({ type: 'integer', default: 1 }) version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
