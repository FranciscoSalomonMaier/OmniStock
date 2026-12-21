import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { MarketplaceConnectorError } from '../marketplace-connectors/core/marketplace-errors';
import { FiscalStatus } from '../orders/enums/order.enums';
import { SalesChannelConnection } from '../sales-channels/entities/sales-channel-connection.entity';
import {
  FiscalDocument,
  FiscalDocumentEvent,
  FiscalEnvironment,
} from './entities/fiscal-document.entity';
import { withdrawHomologationProjection } from './fiscal-projection';
import { FiscalCredentials } from './fiscal-credentials';
import {
  FiscalStorageError,
  FiscalStorageService,
} from './fiscal-storage.service';
import { FiscalSyncSource } from './fiscal-sync.jobs';
import { InvalidNfeXmlError, validateAuthorizedNfeXml } from './nfe-xml';
import { canDownloadXml } from './providers/fiscal-provider.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';
import { sanitizeProviderText } from './providers/mercado-livre-invoice.mapper';

export type XmlFetchOutcome =
  'STORED' | 'ALREADY_STORED' | 'NOT_AVAILABLE' | 'UNSUPPORTED' | 'ERROR';
export interface XmlFetchResult {
  outcome: XmlFetchOutcome;
  error: { code: string; message: string; retryable: boolean } | null;
}
interface XmlOptions {
  source: FiscalSyncSource;
  userId?: string | null;
  correlationId?: string;
  /** Job mode: rethrow retryable failures so the queue retries. */
  throwRetryable?: boolean;
}

/** Failures that count towards giving up on automatic XML retrieval. */
export const XML_FAILURE_ACTIONS = [
  'XML_NOT_AVAILABLE',
  'XML_DOWNLOAD_FAILED',
  'XML_INVALID',
  'XML_STORAGE_FAILED',
];
/** The authorized XML stays valid after a cancellation and can still be served. */
const XML_STATUSES = [FiscalStatus.AUTHORIZED, FiscalStatus.CANCELED];

/**
 * Authorized NF-e XML: retrieval from the marketplace (read only), private
 * encrypted storage and authenticated download. XML problems never change the
 * fiscal status of a document or order.
 */
@Injectable()
export class FiscalXmlService {
  constructor(
    private readonly db: DataSource,
    private readonly providers: FiscalProviderRegistry,
    private readonly credentials: FiscalCredentials,
    private readonly storage: FiscalStorageService,
  ) {}

  private async loadDocument(companyId: string, documentId: string) {
    const doc = await this.db
      .getRepository(FiscalDocument)
      .findOneBy({ companyId, id: documentId });
    if (!doc) throw new NotFoundException('Nota fiscal não encontrada.');
    return doc;
  }

  private event(
    m: EntityManager | DataSource,
    doc: FiscalDocument,
    action: string,
    options: XmlOptions,
    correlationId: string,
    details: Record<string, unknown> | null = null,
  ) {
    const repo = m.getRepository(FiscalDocumentEvent);
    return repo.save(
      repo.create({
        companyId: doc.companyId,
        fiscalDocumentId: doc.id,
        orderId: null,
        source: options.source,
        action,
        previousStatus: null,
        newStatus: null,
        details,
        performedBy: options.userId ?? null,
        correlationId,
      }),
    );
  }

  private async readStored(doc: FiscalDocument) {
    if (!doc.xmlStorageKey || !doc.xmlSha256) return null;
    return this.storage.get(doc.xmlStorageKey, doc.xmlSha256);
  }

  /** Downloads, validates and stores the authorized XML of a document. */
  async fetchAndStore(
    companyId: string,
    documentId: string,
    options: XmlOptions,
  ): Promise<XmlFetchResult> {
    const correlationId = options.correlationId ?? randomUUID();
    const doc = await this.loadDocument(companyId, documentId);
    if (doc.status !== FiscalStatus.AUTHORIZED || !doc.accessKey)
      return { outcome: 'NOT_AVAILABLE', error: null };
    if (doc.xmlStorageKey)
      try {
        await this.readStored(doc);
        return { outcome: 'ALREADY_STORED', error: null };
      } catch (error) {
        // Missing or tampered file: the marketplace copy replaces it.
        await this.event(
          this.db,
          doc,
          'XML_INTEGRITY_FAILED',
          options,
          correlationId,
          {
            code: error instanceof FiscalStorageError ? error.code : 'UNKNOWN',
          },
        );
      }
    const connection = await this.db
      .getRepository(SalesChannelConnection)
      .findOne({
        where: { id: doc.salesChannelConnectionId, companyId },
        relations: { channel: true },
      });
    const provider = this.providers.get(connection?.channel?.code);
    if (!connection?.externalAccountId || !canDownloadXml(provider))
      return { outcome: 'UNSUPPORTED', error: null };

    const fail = async (
      action: string,
      code: string,
      message: string,
      retryable: boolean,
      original?: unknown,
    ): Promise<XmlFetchResult> => {
      const clean = sanitizeProviderText(message, 300);
      await this.event(this.db, doc, action, options, correlationId, {
        code,
        message: clean,
      });
      if (options.throwRetryable && retryable)
        throw original instanceof Error ? original : new Error(code);
      return { outcome: 'ERROR', error: { code, message: clean, retryable } };
    };

    let xml: Buffer | null;
    try {
      xml = await provider.downloadAuthorizedXml({
        accessToken: await this.credentials.accessToken(connection),
        accountId: connection.externalAccountId,
        externalInvoiceId: doc.externalInvoiceId,
      });
    } catch (error) {
      const e =
        error instanceof MarketplaceConnectorError
          ? error
          : new MarketplaceConnectorError(
              'UNKNOWN_PROVIDER_ERROR',
              'Falha inesperada ao baixar o XML.',
              true,
            );
      return fail('XML_DOWNLOAD_FAILED', e.code, e.message, e.retryable, e);
    }
    if (!xml) {
      await this.event(
        this.db,
        doc,
        'XML_NOT_AVAILABLE',
        options,
        correlationId,
      );
      return { outcome: 'NOT_AVAILABLE', error: null };
    }
    let environment: FiscalEnvironment;
    try {
      environment = validateAuthorizedNfeXml(xml, doc.accessKey)
        .environment as FiscalEnvironment;
      if (
        doc.environment !== FiscalEnvironment.UNKNOWN &&
        doc.environment !== environment
      )
        throw new InvalidNfeXmlError(
          'O ambiente do XML (tpAmb) não confere com o informado pelo marketplace.',
        );
    } catch (error) {
      if (!(error instanceof InvalidNfeXmlError)) throw error;
      return fail('XML_INVALID', 'XML_INVALID', error.reason, false);
    }

    try {
      return await this.db.transaction(async (m) => {
        const locked = await m
          .getRepository(FiscalDocument)
          .createQueryBuilder('d')
          .setLock('pessimistic_write')
          .where('d.companyId=:companyId AND d.id=:id', {
            companyId,
            id: documentId,
          })
          .getOneOrFail();
        if (
          locked.accessKey !== doc.accessKey ||
          (locked.environment !== FiscalEnvironment.UNKNOWN &&
            locked.environment !== environment)
        )
          throw new InvalidNfeXmlError(
            'A nota mudou durante o download do XML.',
          );
        const key = this.storage.xmlKey(companyId, documentId);
        const hash = await this.storage.put(key, xml);
        await m.getRepository(FiscalDocument).update(
          { companyId, id: documentId },
          {
            xmlStorageKey: key,
            xmlSha256: hash,
            xmlAvailable: true,
            environment,
          },
        );
        await this.event(m, locked, 'XML_STORED', options, correlationId, {
          sha256: hash,
          bytes: xml.length,
          environment,
        });
        if (environment === FiscalEnvironment.HOMOLOGATION)
          await withdrawHomologationProjection(
            m,
            { ...locked, environment },
            {
              source: options.source,
              userId: options.userId ?? null,
              correlationId,
            },
          );
        return { outcome: 'STORED' as const, error: null };
      });
    } catch (error) {
      if (error instanceof InvalidNfeXmlError)
        return fail('XML_INVALID', 'XML_INVALID', error.reason, false);
      if (error instanceof FiscalStorageError)
        return fail(
          'XML_STORAGE_FAILED',
          error.code,
          error.message,
          error.code !== 'STORAGE_NOT_CONFIGURED',
          error,
        );
      throw error;
    }
  }

  /**
   * Authenticated download for the document's own company. The stored copy is
   * served after its integrity check; a missing or tampered copy of an
   * authorized invoice is fetched again from the marketplace.
   */
  async download(companyId: string, documentId: string, userId: string) {
    const correlationId = randomUUID();
    const options: XmlOptions = { source: FiscalSyncSource.MANUAL, userId };
    let doc = await this.loadDocument(companyId, documentId);
    if (!XML_STATUSES.includes(doc.status) || !doc.accessKey)
      throw new ConflictException(
        'O XML só está disponível para notas autorizadas.',
      );
    let data: Buffer | null = null;
    try {
      data = await this.readStored(doc);
    } catch (error) {
      // For authorized invoices fetchAndStore records the failure itself.
      if (doc.status !== FiscalStatus.AUTHORIZED)
        await this.event(
          this.db,
          doc,
          'XML_INTEGRITY_FAILED',
          options,
          correlationId,
          {
            code: error instanceof FiscalStorageError ? error.code : 'UNKNOWN',
          },
        );
    }
    if (!data) {
      if (doc.status !== FiscalStatus.AUTHORIZED)
        throw new ConflictException(
          'O XML desta nota não está armazenado no Omni. Baixe-o no painel do marketplace.',
        );
      const result = await this.fetchAndStore(companyId, documentId, {
        ...options,
        correlationId,
      });
      if (result.outcome === 'NOT_AVAILABLE')
        throw new ConflictException(
          'O marketplace ainda não disponibilizou o XML desta nota.',
        );
      if (result.outcome === 'UNSUPPORTED')
        throw new ConflictException(
          'O canal desta nota não permite baixar o XML pelo Omni.',
        );
      if (result.outcome === 'ERROR')
        throw new ServiceUnavailableException(
          `Não foi possível obter o XML: ${result.error?.message ?? 'erro desconhecido'}`,
        );
      doc = await this.loadDocument(companyId, documentId);
      try {
        data = await this.readStored(doc);
      } catch {
        data = null;
      }
      if (!data)
        throw new ServiceUnavailableException(
          'Não foi possível ler o XML armazenado.',
        );
    }
    await this.event(this.db, doc, 'XML_DOWNLOADED', options, correlationId, {
      sha256: doc.xmlSha256,
    });
    return { data, filename: `NFe${doc.accessKey}.xml` };
  }

  /**
   * Authorized documents still without a stored XML, on connected accounts,
   * that have not failed too often or too recently.
   */
  xmlCandidates(limit: number) {
    return this.db.query<Array<{ companyId: string; documentId: string }>>(
      `SELECT d.company_id AS "companyId", d.id AS "documentId"
         FROM fiscal_documents d
         JOIN sales_channel_connections c ON c.id=d.sales_channel_connection_id
              AND c.company_id=d.company_id AND c.status='CONNECTED'
        WHERE d.status='AUTHORIZED' AND d.access_key IS NOT NULL AND d.xml_storage_key IS NULL
          AND COALESCE(d.authorized_at,d.created_at) > now() - interval '30 days'
          AND (SELECT count(*) FROM fiscal_document_events e
                WHERE e.company_id=d.company_id AND e.fiscal_document_id=d.id
                  AND e.action = ANY($2::text[])) < 5
          AND NOT EXISTS(SELECT 1 FROM fiscal_document_events e
                WHERE e.company_id=d.company_id AND e.fiscal_document_id=d.id
                  AND e.action = ANY($2::text[]) AND e.created_at > now() - interval '1 hour')
        ORDER BY d.authorized_at NULLS LAST, d.id
        LIMIT $1`,
      [limit, XML_FAILURE_ACTIONS],
    );
  }
}
