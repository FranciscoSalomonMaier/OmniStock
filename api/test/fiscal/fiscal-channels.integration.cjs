// FISCAL 4: fiscal settings per marketplace connection and marketplace product fiscal data.
// Disposable local PostgreSQL only; no marketplace calls.
require('reflect-metadata');
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { Client } = require('pg');

const url = process.env.FISCAL_TEST_DATABASE_URL;
if (!url)
  throw Error(
    'Use FISCAL_TEST_DATABASE_URL with a disposable test PostgreSQL.',
  );
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw Error('Only local test database hosts are allowed');
const name = 'fiscal_channels_test_' + randomUUID().replace(/-/g, '');
const admin = new Client({ connectionString: url });
let db, httpApp;

(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url);
  target.pathname = '/' + name;
  db = new DataSource({
    type: 'postgres',
    url: target.toString(),
    entities: [__dirname + '/../../src/**/*.entity.ts'],
    migrations: [__dirname + '/../../src/database/migrations/*.ts'],
    synchronize: false,
  });
  await db.initialize();
  await db.runMigrations();

  let checks = 0;
  const ok = (condition, message) => {
    assert.ok(condition, message);
    checks++;
    console.log('PASS', message);
  };
  const create = async (table, data) => {
    const columns = await db.query(
      'SELECT column_name,data_type,is_nullable,column_default,udt_name,character_maximum_length AS max FROM information_schema.columns WHERE table_name=$1',
      [table],
    );
    for (const c of columns) {
      if (
        c.column_name in data ||
        c.is_nullable === 'YES' ||
        c.column_default !== null
      )
        continue;
      if (c.data_type === 'USER-DEFINED')
        data[c.column_name] = (
          await db.query(
            'SELECT enumlabel FROM pg_enum JOIN pg_type ON enumtypid=pg_type.oid WHERE typname=$1 ORDER BY enumsortorder LIMIT 1',
            [c.udt_name],
          )
        )[0].enumlabel;
      else
        data[c.column_name] =
          c.data_type === 'uuid'
            ? randomUUID()
            : c.data_type.includes('timestamp')
              ? new Date()
              : c.data_type === 'boolean'
                ? true
                : ['integer', 'numeric', 'bigint'].includes(c.data_type)
                  ? 0
                  : c.data_type === 'jsonb'
                    ? {}
                    : ('t' + randomUUID().replace(/-/g, '')).slice(
                        0,
                        c.max || 12,
                      );
    }
    const keys = Object.keys(data);
    return (
      await db.query(
        `INSERT INTO "${table}"(${keys.map((k) => '"' + k + '"').join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
        Object.values(data),
      )
    )[0];
  };

  // Migration rollback and reapply.
  // Undo later migrations first, then this one.
  while (
    (await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1'))[0]
      .name !== 'CreateFiscalChannelSettings1800000001200'
  )
    await db.undoLastMigration();
  await db.undoLastMigration();
  ok(
    (await db.query("SELECT to_regclass('fiscal_channel_settings') AS t"))[0]
      .t === null,
    'migration down drops fiscal_channel_settings',
  );
  await db.runMigrations();
  ok(
    (await db.query("SELECT to_regclass('fiscal_channel_settings') AS t"))[0]
      .t !== null,
    'migration up recreates fiscal_channel_settings',
  );

  const user = (await create('users', { email: 'channels@example.test' })).id;
  const company = (await create('companies', { document: '11111111111111' }))
    .id;
  const other = (await create('companies', { document: '22222222222222' })).id;
  await create('company_members', {
    company_id: company,
    user_id: user,
    role: 'VIEWER',
    is_active: true,
  });
  await create('company_members', {
    company_id: other,
    user_id: user,
    role: 'ADMIN',
    is_active: true,
  });
  const ml = await create('sales_channels', {
    code: 'MERCADO_LIVRE',
    name: 'Mercado Livre',
  });
  const shopee = await create('sales_channels', {
    code: 'SHOPEE',
    name: 'Shopee',
  });
  const connection = (companyId, channel, label) =>
    create('sales_channel_connections', {
      company_id: companyId,
      sales_channel_id: channel.id,
      display_name: label,
      external_account_id: label,
      created_by_user_id: user,
    });
  const mlA = await connection(company, ml, 'ML A');
  const shopeeA = await connection(company, shopee, 'Shopee A');
  const mlOther = await connection(other, ml, 'ML Outra');

  const { FiscalService } = require('../../src/fiscal/fiscal.service');
  const {
    FiscalChannelsService,
  } = require('../../src/fiscal/fiscal-channels.service');
  const {
    FiscalChannelsController,
  } = require('../../src/fiscal/fiscal-channels.controller');
  const {
    FiscalPermissionsGuard,
  } = require('../../src/fiscal/fiscal-permissions');
  const {
    FiscalProviderRegistry,
  } = require('../../src/fiscal/providers/fiscal-provider.registry');
  const {
    MercadoLivreFiscalProvider,
  } = require('../../src/fiscal/providers/mercado-livre-fiscal.provider');
  const fiscal = new FiscalService(db);
  const channels = new FiscalChannelsService(
    fiscal,
    new FiscalProviderRegistry(new MercadoLivreFiscalProvider({})),
    { on: false },
  );

  // Products linked to listings.
  const est = await fiscal.saveEstablishment(company, user, {
    name: 'Matriz',
    legalName: 'Empresa Teste',
    cnpj: '11222333000181',
    taxRegime: 'SIMPLES_NACIONAL',
    stateRegistrationIndicator: '2',
    stateRegistration: 'ISENTO',
    address: {
      street: 'Rua Teste',
      number: '10',
      district: 'Centro',
      postalCode: '01001000',
      municipalityCode: '3550308',
      city: 'São Paulo',
      state: 'SP',
      countryCode: '1058',
      country: 'Brasil',
    },
  });
  await fiscal.setDefault(company, user, est.id);
  const product = (companyId, sku, extra = {}) =>
    create('products', {
      company_id: companyId,
      sku,
      name: sku,
      sale_price: '10.00',
      status: 'ACTIVE',
      ...extra,
    });
  const link = async (companyId, conn, productId) => {
    const listing = await create('marketplace_listings', {
      company_id: companyId,
      connection_id: conn.id,
      sales_channel_id: conn.sales_channel_id,
      external_item_id: 'MLB' + Math.floor(Math.random() * 1e9),
    });
    await create('product_marketplace_links', {
      company_id: companyId,
      product_id: productId,
      marketplace_listing_id: listing.id,
      status: 'ACTIVE',
      linked_by_user_id: user,
      linked_at: new Date(),
    });
  };
  const profile = (productId, data) =>
    create('product_fiscal_profiles', {
      company_id: company,
      product_id: productId,
      valid_from: new Date(Date.now() - 86400000),
      ...data,
    });
  const complete = await product(company, 'A-COMPLETO', {
    barcode: '7890000000001',
    weight: '0.500',
  });
  await profile(complete.id, {
    ncm: '85131010',
    origin: '0',
    csosn: '102',
    accountant_review_status: 'APPROVED',
  });
  await link(company, mlA, complete.id);
  await link(company, mlA, complete.id);
  const missing = await product(company, 'B-SEM-PERFIL');
  await link(company, mlA, missing.id);
  const noCsosn = await product(company, 'C-SEM-CSOSN', {
    barcode: '7890000000002',
    weight: '1',
  });
  await profile(noCsosn.id, { ncm: '1234', origin: '0' });
  await link(company, mlA, noCsosn.id);
  const kit = await product(company, 'D-KIT', {
    barcode: '7890000000003',
    weight: '2',
  });
  await create('product_bundles', {
    company_id: company,
    bundle_product_id: kit.id,
    active: true,
  });
  await profile(kit.id, {
    ncm: '85131010',
    origin: '0',
    csosn: '102',
    accountant_review_status: 'APPROVED',
  });
  await link(company, mlA, kit.id);
  const shopeeOnly = await product(company, 'E-SO-SHOPEE');
  await link(company, shopeeA, shopeeOnly.id);
  const otherProduct = await product(other, 'F-OUTRA-EMPRESA');
  await link(other, mlOther, otherProduct.id);
  const inactive = await product(company, 'G-INATIVO', { status: 'INACTIVE' });
  await link(company, mlA, inactive.id);

  const report = await channels.marketplaceProducts(company, {});
  const bySku = Object.fromEntries(report.data.map((p) => [p.sku, p]));
  ok(
    Object.keys(bySku).sort().join() ===
      'A-COMPLETO,B-SEM-PERFIL,C-SEM-CSOSN,D-KIT',
    'report lists only active products linked to this company Mercado Livre listings',
  );
  ok(
    bySku['A-COMPLETO'].complete && bySku['A-COMPLETO'].listings === 2,
    'product with two listings appears once and is complete',
  );
  ok(
    !bySku['B-SEM-PERFIL'].complete &&
      bySku['B-SEM-PERFIL'].errors.some((e) => e.code === 'NO_PROFILE'),
    'product without profile is incomplete',
  );
  ok(
    ['NCM', 'CSOSN'].every((code) =>
      bySku['C-SEM-CSOSN'].errors.some((e) => e.code === code),
    ),
    'invalid NCM and missing CSOSN flagged for Simples Nacional',
  );
  ok(
    bySku['D-KIT'].kind === 'KIT' &&
      bySku['D-KIT'].complete &&
      bySku['D-KIT'].warnings.some((w) => w.code === 'KIT_OWN_CLASSIFICATION'),
    'kit evaluated on its own profile with a kit warning',
  );
  ok(
    report.summary.linkedProducts === 4 &&
      report.summary.incomplete === 2 &&
      report.summary.kits === 1,
    'report summary',
  );
  const incomplete = await channels.marketplaceProducts(company, {
    onlyIncomplete: true,
    limit: 1,
    page: 2,
  });
  ok(
    incomplete.meta.total === 2 &&
      incomplete.data.length === 1 &&
      !incomplete.data[0].complete,
    'incomplete filter with pagination',
  );
  await assert.rejects(
    () => channels.marketplaceProducts(company, { connectionId: mlOther.id }),
    /não encontrada/,
  );
  checks++;
  console.log('PASS report rejects a connection of another company');

  // HTTP: guards, permissions, validation.
  const { Test } = require('@nestjs/testing');
  const { ValidationPipe, UnauthorizedException } = require('@nestjs/common');
  const { CompanyGuard } = require('../../src/companies/guards/company.guard');
  const { CompaniesService } = require('../../src/companies/companies.service');
  const { JwtAuthGuard } = require('../../src/auth/guards/jwt-auth.guard');
  const mod = await Test.createTestingModule({
    controllers: [FiscalChannelsController],
    providers: [
      { provide: DataSource, useValue: db },
      { provide: FiscalChannelsService, useValue: channels },
      FiscalPermissionsGuard,
      CompanyGuard,
      {
        provide: CompaniesService,
        useValue: {
          activeMembership: async (companyId, userId) =>
            (
              await db.query(
                'SELECT company_id AS "companyId",user_id AS "userId",role FROM company_members WHERE company_id=$1 AND user_id=$2 AND is_active',
                [companyId, userId],
              )
            )[0] || null,
        },
      },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({
      canActivate: (c) => {
        const req = c.switchToHttp().getRequest();
        if (req.headers.authorization !== 'Bearer fiscal-test-only')
          throw new UnauthorizedException();
        req.user = { id: user };
        return true;
      },
    })
    .compile();
  httpApp = mod.createNestApplication({ logger: false });
  httpApp.setGlobalPrefix('api');
  httpApp.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await httpApp.listen(0, '127.0.0.1');
  const port = httpApp.getHttpServer().address().port;
  const request = (
    path,
    method = 'GET',
    body,
    companyId = company,
    auth = true,
  ) =>
    fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: 'Bearer fiscal-test-only' } : {}),
        'X-Company-Id': companyId,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  ok(
    (await request('/fiscal/channels', 'GET', undefined, company, false))
      .status === 401,
    'HTTP missing authentication denied',
  );
  let res = await request('/fiscal/channels?logisticType=fulfillment');
  ok(res.status === 200, 'HTTP VIEWER can read channels');
  const list = (await res.json()).data;
  ok(
    list.length === 2 && list.every((c) => c.connectionId !== mlOther.id),
    'channel list only shows this company connections',
  );
  const mlView = list.find((c) => c.connectionId === mlA.id),
    shopeeView = list.find((c) => c.connectionId === shopeeA.id);
  ok(
    mlView.invoicingStatus === 'ENABLED' &&
      mlView.invoicingStatusSource === 'DEFAULT' &&
      mlView.provider === 'MERCADO_LIVRE_FATURADOR' &&
      mlView.capabilities.REQUEST_ISSUANCE.mode === 'AUTOMATIC',
    'Mercado Livre defaults to lookup on (DEFAULT) and Full capabilities',
  );
  ok(
    shopeeView.invoicingStatus === 'UNKNOWN' &&
      shopeeView.invoicingStatusSource === 'DEFAULT',
    'channel without invoice lookup stays UNKNOWN',
  );
  ok(
    Object.values(shopeeView.capabilities).every(
      (c) => c.mode === 'UNSUPPORTED',
    ),
    'channel without fiscal integration is all unsupported',
  );
  ok(
    Object.entries(mlView.capabilities).every(
      ([op, c]) =>
        c.implemented === ['QUERY_INVOICE', 'DOWNLOAD_XML'].includes(op),
    ),
    'only read-only operations (invoice query, XML) are implemented',
  );
  ok(
    (await request('/fiscal/channels?logisticType=../../x')).status === 400,
    'HTTP invalid logistic type rejected',
  );
  const body = {
    invoicingStatus: 'ENABLED',
    notes: 'Faturador ativado no painel',
    reason: 'Configuração inicial',
  };
  ok(
    (await request(`/fiscal/channels/${mlA.id}`, 'PUT', body)).status === 403,
    'HTTP VIEWER cannot manage channel settings',
  );

  await db.query(
    "UPDATE company_members SET role='ADMIN' WHERE company_id=$1 AND user_id=$2",
    [company, user],
  );
  ok(
    (
      await request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        companyId: other,
      })
    ).status === 400,
    'HTTP mass assignment denied',
  );
  ok(
    (
      await request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        invoicingStatus: 'AUTHORIZED',
      })
    ).status === 400,
    'HTTP invalid invoicing status denied',
  );
  ok(
    (
      await request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        reason: undefined,
      })
    ).status === 400,
    'HTTP reason required',
  );
  ok(
    (await request(`/fiscal/channels/${mlOther.id}`, 'PUT', body)).status ===
      404,
    'HTTP connection of another company hidden',
  );
  ok(
    (
      await db.query(
        'SELECT count(*)::int n FROM fiscal_channel_settings WHERE sales_channel_connection_id=$1',
        [mlOther.id],
      )
    )[0].n === 0,
    'nothing written for another company connection',
  );
  res = await request(`/fiscal/channels/${mlA.id}`, 'PUT', body);
  const saved = await res.json();
  ok(
    res.status === 200 &&
      saved.invoicingStatus === 'ENABLED' &&
      saved.version === 1 &&
      saved.declaredBy === user,
    'HTTP first configuration saved',
  );
  ok(
    (
      await request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        invoicingStatus: 'NOT_ENABLED',
      })
    ).status === 409,
    'HTTP update without the read version conflicts',
  );
  ok(
    (
      await request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        expectedVersion: 7,
      })
    ).status === 409,
    'HTTP stale version conflicts',
  );
  const concurrent = await Promise.all(
    [1, 2].map(() =>
      request(`/fiscal/channels/${mlA.id}`, 'PUT', {
        ...body,
        invoicingStatus: 'NOT_ENABLED',
        expectedVersion: 1,
      }),
    ),
  );
  ok(
    concurrent
      .map((r) => r.status)
      .sort()
      .join() === '200,409',
    'concurrent updates with the same version: one wins',
  );
  const audit = await db.query(
    "SELECT action, reason, performed_by FROM fiscal_audit_logs WHERE company_id=$1 AND entity_type='FISCAL_CHANNEL_SETTING' ORDER BY created_at",
    [company],
  );
  ok(
    audit.map((a) => a.action).join() === 'CREATE,UPDATE' &&
      audit.every(
        (a) => a.performed_by === user && a.reason === 'Configuração inicial',
      ),
    'changes audited with author and reason',
  );
  res = await request(`/fiscal/marketplace-products?onlyIncomplete=true`);
  ok(
    res.status === 200 && (await res.json()).meta.total === 2,
    'HTTP marketplace product report',
  );
  ok(
    (await request(`/fiscal/marketplace-products?connectionId=${mlOther.id}`))
      .status === 404,
    'HTTP report hides another company connection',
  );

  console.log('ALL FISCAL CHANNEL CHECKS PASSED:', checks);
})()
  .catch((e) => {
    console.error(e.message);
    console.error(e.stack?.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (httpApp) await httpApp.close();
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });
