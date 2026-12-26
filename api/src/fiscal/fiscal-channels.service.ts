import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SalesChannelCode } from '../sales-channels/enums/sales-channel.enums';
import { effectiveInvoicingStatus } from './fiscal-invoicing-default';
import {
  ChannelInvoicingStatus,
  FiscalChannelSetting,
} from './entities/fiscal-channel-setting.entity';
import { FiscalEstablishment } from './entities/fiscal.entity';
import {
  MarketplaceProductsQueryDto,
  UpdateFiscalChannelDto,
  UpdateFiscalIssuanceDto,
} from './fiscal-channels.dto';
import { FiscalService } from './fiscal.service';
import { mercadoLivreProductIssues } from './marketplace-fiscal-readiness';
import { FiscalIssuanceSwitch } from './fiscal-issuance-switch';
import {
  canRequestIssuance,
  type FiscalProvider,
} from './providers/fiscal-provider.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';

interface ConnectionRow {
  id: string;
  displayName: string;
  externalAccountId: string | null;
  status: string;
  channelCode: SalesChannelCode;
}

@Injectable()
export class FiscalChannelsService {
  constructor(
    private fiscal: FiscalService,
    private providers: FiscalProviderRegistry,
    private issuanceSwitch: FiscalIssuanceSwitch,
  ) {}

  private connections(companyId: string, connectionId?: string) {
    return this.fiscal.db.query<ConnectionRow[]>(
      `SELECT c.id, c.display_name AS "displayName", c.external_account_id AS "externalAccountId",
              c.status, s.code AS "channelCode"
         FROM sales_channel_connections c
         JOIN sales_channels s ON s.id = c.sales_channel_id
        WHERE c.company_id = $1 AND ($2::uuid IS NULL OR c.id = $2)
        ORDER BY c.display_name, c.id`,
      [companyId, connectionId ?? null],
    );
  }

  private view(
    c: ConnectionRow,
    s: FiscalChannelSetting | undefined,
    logisticType: string | null,
  ) {
    const provider = this.providers.get(c.channelCode);
    const effective = effectiveInvoicingStatus(provider, s?.invoicingStatus);
    const issuanceAvailable =
      this.issuanceSwitch.on && canRequestIssuance(provider);
    const issuanceEnabled = issuanceAvailable && s?.issuanceEnabled === true;
    return {
      connectionId: c.id,
      displayName: c.displayName,
      externalAccountId: c.externalAccountId,
      connectionStatus: c.status,
      channelCode: c.channelCode,
      provider: provider.name,
      invoicingStatus: effective.status,
      invoicingStatusSource: effective.source,
      notes: s?.notes ?? null,
      declaredAt: s?.declaredAt ?? null,
      declaredBy: s?.declaredBy ?? null,
      version: s?.version ?? null,
      logisticType,
      issuance: { available: issuanceAvailable, enabled: issuanceEnabled },
      capabilities: provider.getCapabilities({ logisticType, issuanceEnabled }),
    };
  }

  async list(companyId: string, logisticType: string | null) {
    const rows = await this.connections(companyId);
    const settings = await this.fiscal.db
      .getRepository(FiscalChannelSetting)
      .findBy({ companyId });
    const byConnection = new Map(
      settings.map((s) => [s.salesChannelConnectionId, s]),
    );
    return {
      data: rows.map((c) => this.view(c, byConnection.get(c.id), logisticType)),
    };
  }

  async get(
    companyId: string,
    connectionId: string,
    logisticType: string | null,
  ) {
    const [c] = await this.connections(companyId, connectionId);
    if (!c)
      throw new NotFoundException('Conexão não encontrada nesta empresa.');
    const s = await this.fiscal.db
      .getRepository(FiscalChannelSetting)
      .findOneBy({ companyId, salesChannelConnectionId: connectionId });
    return this.view(c, s ?? undefined, logisticType);
  }

  async update(
    companyId: string,
    userId: string,
    connectionId: string,
    d: UpdateFiscalChannelDto,
  ) {
    await this.change(companyId, userId, connectionId, d, (next) => {
      Object.assign(next, {
        invoicingStatus: d.invoicingStatus,
        notes: d.notes?.trim() || null,
        declaredAt: new Date(),
        declaredBy: userId,
      });
    });
    return this.get(companyId, connectionId, null);
  }

  /** Turning it on needs the general switch; turning it off always works. */
  async updateIssuance(
    companyId: string,
    userId: string,
    connectionId: string,
    d: UpdateFiscalIssuanceDto,
  ) {
    await this.change(companyId, userId, connectionId, d, (next, provider) => {
      if (d.enabled && !this.issuanceSwitch.on)
        throw new ConflictException(
          'A emissão de notas está desligada no servidor.',
        );
      if (d.enabled && !canRequestIssuance(provider))
        throw new ConflictException('Este canal não emite notas pelo Omni.');
      next.issuanceEnabled = d.enabled;
    });
    return this.get(companyId, connectionId, null);
  }

  private change(
    companyId: string,
    userId: string,
    connectionId: string,
    d: { expectedVersion?: number; reason: string },
    apply: (next: FiscalChannelSetting, provider: FiscalProvider) => void,
  ) {
    return this.fiscal.transaction(companyId, async (m) => {
      const [c] = await m.query<ConnectionRow[]>(
        `SELECT c.id, s.code AS "channelCode" FROM sales_channel_connections c
           JOIN sales_channels s ON s.id = c.sales_channel_id
          WHERE c.company_id = $1 AND c.id = $2`,
        [companyId, connectionId],
      );
      if (!c)
        throw new NotFoundException('Conexão não encontrada nesta empresa.');
      const repo = m.getRepository(FiscalChannelSetting);
      const current = await repo.findOneBy({
        companyId,
        salesChannelConnectionId: connectionId,
      });
      if ((current?.version ?? undefined) !== d.expectedVersion)
        throw new ConflictException(
          'A configuração fiscal foi alterada por outra pessoa. Recarregue e tente novamente.',
        );
      const before = current ? { ...current } : null;
      const next =
        current ??
        repo.create({
          companyId,
          salesChannelConnectionId: connectionId,
          invoicingStatus: ChannelInvoicingStatus.UNKNOWN,
          issuanceEnabled: false,
          version: 0,
        });
      const provider = this.providers.get(c.channelCode);
      next.provider = provider.name;
      apply(next, provider);
      next.version++;
      const saved = await repo.save(next);
      await this.fiscal.audit(
        m,
        companyId,
        'FISCAL_CHANNEL_SETTING',
        saved.id,
        before ? 'UPDATE' : 'CREATE',
        before,
        saved,
        userId,
        d.reason,
      );
    });
  }

  /**
   * Products linked to Mercado Livre listings and the fiscal data the
   * Faturador asks for. A product linked to several listings appears once.
   */
  async marketplaceProducts(companyId: string, q: MarketplaceProductsQueryDto) {
    if (q.connectionId) {
      const [c] = await this.connections(companyId, q.connectionId);
      if (!c)
        throw new NotFoundException('Conexão não encontrada nesta empresa.');
    }
    const products = await this.fiscal.db.query<
      Array<{
        id: string;
        sku: string;
        name: string;
        barcode: string | null;
        weight: string | null;
        isKit: boolean;
        listings: number;
      }>
    >(
      `SELECT p.id, p.sku, p.name, p.barcode, p.weight::text AS weight,
              EXISTS(SELECT 1 FROM product_bundles b WHERE b.company_id = p.company_id
                       AND b.bundle_product_id = p.id AND b.active) AS "isKit",
              count(DISTINCT l.id)::int AS listings
         FROM products p
         JOIN product_marketplace_links pl ON pl.company_id = p.company_id
              AND pl.product_id = p.id AND pl.status = 'ACTIVE'
         JOIN marketplace_listings l ON l.id = pl.marketplace_listing_id AND l.company_id = p.company_id
         JOIN sales_channel_connections c ON c.id = l.connection_id AND c.company_id = p.company_id
         JOIN sales_channels s ON s.id = c.sales_channel_id AND s.code = $2
        WHERE p.company_id = $1 AND p.status = 'ACTIVE'
          AND ($3::uuid IS NULL OR c.id = $3)
        GROUP BY p.id
        ORDER BY p.name, p.id`,
      [companyId, SalesChannelCode.MERCADO_LIVRE, q.connectionId ?? null],
    );
    const profiles = products.length
      ? await this.fiscal.db.query<
          Array<{
            productId: string;
            ncm: string | null;
            origin: string | null;
            csosn: string | null;
            accountantReviewStatus: string;
          }>
        >(
          `SELECT DISTINCT ON (product_id) product_id AS "productId", ncm, origin, csosn,
                  accountant_review_status AS "accountantReviewStatus"
             FROM product_fiscal_profiles
            WHERE company_id = $1 AND product_id = ANY($2::uuid[]) AND active
              AND valid_from <= now() AND (valid_until IS NULL OR valid_until > now())
            ORDER BY product_id, version DESC`,
          [companyId, products.map((p) => p.id)],
        )
      : [];
    const profileOf = new Map(profiles.map((p) => [p.productId, p]));
    const establishment = await this.fiscal.db.manager.findOneBy(
      FiscalEstablishment,
      { companyId, isDefault: true, active: true },
    );
    const evaluated = products.map((p) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      kind: p.isKit ? 'KIT' : 'PRODUCT',
      listings: p.listings,
      ...mercadoLivreProductIssues({
        isKit: p.isKit,
        barcode: p.barcode,
        weight: p.weight,
        taxRegime: establishment?.taxRegime ?? null,
        profile: profileOf.get(p.id) ?? null,
      }),
    }));
    const filtered = q.onlyIncomplete
      ? evaluated.filter((p) => !p.complete)
      : evaluated;
    const page = q.page || 1,
      limit = q.limit || 20;
    return {
      data: filtered.slice((page - 1) * limit, page * limit),
      meta: { total: filtered.length, page, limit },
      summary: {
        linkedProducts: evaluated.length,
        incomplete: evaluated.filter((p) => !p.complete).length,
        kits: evaluated.filter((p) => p.kind === 'KIT').length,
      },
    };
  }
}
