// FISCAL 6: authorized NF-e XML retrieval, encrypted storage and download, with sanitized
// fixtures and a stubbed HTTP client. Disposable local PostgreSQL only; nothing reaches the marketplace.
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
const name = 'fiscal_xml_test_' + randomUUID().replace(/-/g, '');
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

  const user = (await create('users', { email: 'docs@example.test' })).id;
  const companyA = (await create('companies', { document: '11111111111111' }))
    .id;
  const companyB = (await create('companies', { document: '22222222222222' }))
    .id;
  await create('company_members', {
    company_id: companyA,
    user_id: user,
    role: 'VIEWER',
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
  const {
    SalesChannelConnection,
  } = require('../../src/sales-channels/entities/sales-channel-connection.entity');
  const connect = async (companyId, channel, account) => {
    const row = await create('sales_channel_connections', {
      company_id: companyId,
      sales_channel_id: channel.id,
      display_name: account,
      external_account_id: account,
      status: 'CONNECTED',
      created_by_user_id: user,
    });
    return db
      .getRepository(SalesChannelConnection)
      .findOneOrFail({ where: { id: row.id }, relations: { channel: true } });
  };
  const connA = await connect(companyA, ml, '900000001');
  const connB = await connect(companyB, ml, '900000002');
  const connShopee = await connect(companyA, shopee, 'shop-1');

  const {
    OrderImportService,
  } = require('../../src/orders/order-import.service');
  const {
    MercadoLivreOrderStatusMapper,
  } = require('../../src/orders/mappers/mercado-livre-order-status.mapper');
  const importer = new OrderImportService(
    db,
    new MercadoLivreOrderStatusMapper(),
  );
  const external = (externalId, updatedAt, overrides = {}) => ({
    externalId,
    externalNumber: externalId,
    status: 'paid',
    paymentStatus: 'approved',
    shippingStatus: 'pending',
    purchasedAt: new Date(Date.now() - 86400000),
    updatedAt: new Date(updatedAt),
    buyer: {
      name: 'Comprador Ficticio',
      document: null,
      email: null,
      phone: null,
    },
    shippingAddress: {
      street: '',
      number: null,
      complement: null,
      district: null,
      city: '',
      state: '',
      postalCode: '',
      country: 'BR',
    },
    items: [
      {
        externalItemId: 'MLB0000000001',
        variationId: null,
        externalSku: 'SKU-FICT',
        title: 'Item ficticio',
        quantity: 1,
        unitPrice: 10,
        totalPrice: 10,
      },
    ],
    subtotal: 10,
    shippingAmount: 0,
    discountAmount: 0,
    totalAmount: 10,
    currency: 'BRL',
    metadata: {},
    ...overrides,
  });
  const order = (conn, id) =>
    importer.ingestMarketplace(conn, external(id, '2026-12-15T10:00:00Z'));

  // Stubbed Mercado Livre: invoices per order, XML per invoice id.
  const {
    MarketplaceConnectorError,
  } = require('../../src/marketplace-connectors/core/marketplace-errors');
  const notFound = () =>
    new MarketplaceConnectorError(
      'RESOURCE_NOT_FOUND',
      'not found',
      false,
      404,
    );
  const invoices = new Map();
  const xmls = new Map();
  const xmlCalls = [];
  const api = {
    getOrderInvoice: async (token, seller, orderId) => {
      const a = invoices.get(orderId);
      if (!a) throw notFound();
      return JSON.parse(JSON.stringify(a));
    },
    getInvoiceXml: async (token, seller, invoiceId, maxBytes) => {
      xmlCalls.push({ token, seller, invoiceId, maxBytes });
      const x = xmls.get(invoiceId);
      if (!x) throw notFound();
      if (x instanceof Error) throw x;
      return Buffer.from(x);
    },
  };
  const credentials = { accessToken: async () => 'test-token' };
  const scheduled = [];
  const scheduler = {
    scheduleXml: async (companyId, documentId, source) =>
      scheduled.push({ companyId, documentId, source }),
  };
  const { ConfigService } = require('@nestjs/config');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const storageDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'omni-fiscal-xml-'),
  );
  const {
    FiscalStorageService,
  } = require('../../src/fiscal/fiscal-storage.service');
  const storage = new FiscalStorageService(
    new ConfigService({
      FISCAL_STORAGE_DIR: storageDir,
      MARKETPLACE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    }),
  );
  const brokenStorage = new FiscalStorageService(
    new ConfigService({ FISCAL_STORAGE_DIR: storageDir }),
  );
  const {
    MercadoLivreFiscalProvider,
  } = require('../../src/fiscal/providers/mercado-livre-fiscal.provider');
  const {
    FiscalProviderRegistry,
  } = require('../../src/fiscal/providers/fiscal-provider.registry');
  const {
    FiscalDocumentsService,
  } = require('../../src/fiscal/fiscal-documents.service');
  const { FiscalXmlService } = require('../../src/fiscal/fiscal-xml.service');
  const { FiscalSyncSource } = require('../../src/fiscal/fiscal-sync.jobs');
  const registry = new FiscalProviderRegistry(
    new MercadoLivreFiscalProvider(api),
  );
  const docs = new FiscalDocumentsService(db, registry, credentials, scheduler);
  const xml = new FiscalXmlService(db, registry, credentials, storage);
  const xmlBroken = new FiscalXmlService(
    db,
    registry,
    credentials,
    brokenStorage,
  );
  const RECON = { source: FiscalSyncSource.RECONCILIATION };
  const sync = (companyId, orderId) =>
    docs.syncOrder(companyId, orderId, RECON);

  const key = (d) => String(d).repeat(44);
  const nfe = (k, protKey = k, tpAmb = 1) =>
    `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${k}" versao="4.00"><ide><tpAmb>${tpAmb}</tpAmb></ide><dest><CPF>00000000000</CPF><xNome>COMPRADOR FICTICIO</xNome></dest></infNFe></NFe><protNFe versao="4.00"><infProt><tpAmb>${tpAmb}</tpAmb><chNFe>${protKey}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
  const authorized = (id, k, seller = '900000001') => ({
    id,
    status: 'authorized',
    invoice_number: 101,
    invoice_series: '1',
    issued_date: '2026-12-15T10:00:00Z',
    attributes: {
      invoice_key: k,
      protocol: '135260000000001',
      authorization_date: '2026-12-15T10:01:00Z',
      xml_location: `/users/${seller}/invoices/documents/xml/${id}/authorized`,
    },
    fiscal_data: { transaction_type: 'sale' },
    errors: [],
  });
  const docRow = async (id) =>
    (await db.query('SELECT * FROM fiscal_documents WHERE id=$1', [id]))[0];
  const events = async (id, action) =>
    db.query(
      'SELECT * FROM fiscal_document_events WHERE fiscal_document_id=$1 AND action=$2 ORDER BY created_at',
      [id, action],
    );
  const orderRow = async (id) =>
    (await db.query('SELECT * FROM orders WHERE id=$1', [id]))[0];

  // 1. Authorization schedules the XML; the job stores it encrypted.
  const o1 = await order(connA, '5000000000000001');
  invoices.set('5000000000000001', authorized('XINV-1', key(4)));
  let r = await sync(companyA, o1.id);
  ok(
    r.xmlPending &&
      scheduled.length === 1 &&
      scheduled[0].documentId === r.documentId &&
      scheduled[0].companyId === companyA,
    '1. authorized invoice schedules the XML retrieval',
  );
  const d1 = r.documentId;
  xmls.set('XINV-1', nfe(key(4)));
  let x = await xml.fetchAndStore(companyA, d1, RECON);
  let d = await docRow(d1);
  ok(
    x.outcome === 'STORED' &&
      d.xml_storage_key === `fiscal/${companyA}/${d1}.xml.enc` &&
      /^[0-9a-f]{64}$/.test(d.xml_sha256),
    '1. XML stored under a server-built key with its hash',
  );
  ok(
    xmlCalls.at(-1).seller === '900000001' &&
      xmlCalls.at(-1).invoiceId === 'XINV-1' &&
      xmlCalls.at(-1).maxBytes === 2 * 1024 * 1024,
    '1. download uses the connection seller, invoice id and a size limit',
  );
  const raw = await fs.readFile(path.join(storageDir, d.xml_storage_key));
  ok(
    !raw.includes(Buffer.from('COMPRADOR')) &&
      !raw.includes(Buffer.from(key(4))),
    '1. file on disk is encrypted',
  );
  ok(
    (await events(d1, 'XML_STORED')).length === 1 &&
      !JSON.stringify((await events(d1, 'XML_STORED'))[0].details).includes(
        'COMPRADOR',
      ),
    '1. storage audited without XML content',
  );
  const before = xmlCalls.length;
  x = await xml.fetchAndStore(companyA, d1, RECON);
  ok(
    x.outcome === 'ALREADY_STORED' && xmlCalls.length === before,
    '1. stored XML is not downloaded again',
  );
  scheduled.length = 0;
  await sync(companyA, o1.id);
  ok(scheduled.length === 0, '1. stored XML is not scheduled again');

  // 2. XML not available yet: no change to the fiscal status.
  const o2 = await order(connA, '5000000000000002');
  invoices.set('5000000000000002', authorized('XINV-2', key(5)));
  const d2 = (await sync(companyA, o2.id)).documentId;
  x = await xml.fetchAndStore(companyA, d2, RECON);
  ok(
    x.outcome === 'NOT_AVAILABLE' &&
      (await docRow(d2)).xml_storage_key === null &&
      (await docRow(d2)).status === 'AUTHORIZED' &&
      (await orderRow(o2.id)).fiscal_status === 'AUTHORIZED',
    '2. unavailable XML keeps the authorization',
  );
  ok(
    (await events(d2, 'XML_NOT_AVAILABLE')).length === 1,
    '2. unavailable XML recorded',
  );

  // 3. Key mismatch: a different invoice's XML is never stored.
  xmls.set('XINV-2', nfe(key(6)));
  x = await xml.fetchAndStore(companyA, d2, RECON);
  ok(
    x.outcome === 'ERROR' &&
      x.error.code === 'XML_INVALID' &&
      !x.error.retryable &&
      (await docRow(d2)).xml_storage_key === null,
    '3. XML of another key rejected',
  );
  xmls.set(
    'XINV-2',
    '<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]>' + nfe(key(5)),
  );
  x = await xml.fetchAndStore(companyA, d2, RECON);
  ok(x.error?.code === 'XML_INVALID', '3. XML with entities rejected');

  // 4. Storage failure: recorded, retried by the queue, status untouched.
  xmls.set('XINV-2', nfe(key(5)));
  x = await xmlBroken.fetchAndStore(companyA, d2, RECON);
  ok(
    x.outcome === 'ERROR' &&
      x.error.code === 'STORAGE_NOT_CONFIGURED' &&
      (await events(d2, 'XML_STORAGE_FAILED')).length === 1 &&
      (await docRow(d2)).status === 'AUTHORIZED',
    '4. storage failure recorded without touching the fiscal status',
  );
  xmls.set(
    'XINV-2',
    new MarketplaceConnectorError(
      'PROVIDER_UNAVAILABLE',
      'fora do ar',
      true,
      503,
    ),
  );
  let thrown = null;
  try {
    await xml.fetchAndStore(companyA, d2, { ...RECON, throwRetryable: true });
  } catch (e) {
    thrown = e;
  }
  ok(
    thrown?.code === 'PROVIDER_UNAVAILABLE' &&
      (await events(d2, 'XML_DOWNLOAD_FAILED')).length === 1,
    '4. retryable provider failure rethrown in queue mode',
  );

  // 5. Retry policy of the periodic scan.
  let due = await xml.xmlCandidates(50);
  ok(
    !due.some((c) => c.documentId === d2) &&
      !due.some((c) => c.documentId === d1),
    '5. recently failed and stored documents are not retried by the scan',
  );
  await db.query(
    "UPDATE fiscal_document_events SET created_at=now()-interval '2 hours' WHERE fiscal_document_id=$1",
    [d2],
  );
  // d2 has 5 failures so far (not available, 2 invalid, storage, download).
  ok(
    !(await xml.xmlCandidates(50)).some((c) => c.documentId === d2),
    '5. scan gives up after five failures',
  );
  await db.query(
    "DELETE FROM fiscal_document_events WHERE fiscal_document_id=$1 AND action='XML_INVALID'",
    [d2],
  );
  due = await xml.xmlCandidates(50);
  ok(
    due.some((c) => c.documentId === d2 && c.companyId === companyA),
    '5. failed document retried after the cool-down',
  );

  // 6. Not authorized documents have no XML.
  const o3 = await order(connA, '5000000000000003');
  invoices.set('5000000000000003', {
    ...authorized('XINV-3', key(7)),
    status: 'rejected',
  });
  const d3 = (await sync(companyA, o3.id)).documentId;
  ok(
    (await xml.fetchAndStore(companyA, d3, RECON)).outcome === 'NOT_AVAILABLE',
    '6. rejected invoice has no XML',
  );

  // H1. Homologation learnt from the XML withdraws the order projection.
  const oh = await order(connA, '5000000000000009');
  invoices.set('5000000000000009', authorized('XINV-H', key(9)));
  const dh = (await sync(companyA, oh.id)).documentId;
  ok(
    (await orderRow(oh.id)).fiscal_status === 'AUTHORIZED' &&
      (await docRow(dh)).environment === 'UNKNOWN',
    'H1. environment not reported: projected as authorized',
  );
  xmls.set('XINV-H', nfe(key(9), key(9), 2));
  x = await xml.fetchAndStore(companyA, dh, RECON);
  const fh = (
    await db.query('SELECT * FROM order_fiscal_data WHERE order_id=$1', [oh.id])
  )[0];
  ok(
    x.outcome === 'STORED' &&
      (await docRow(dh)).environment === 'HOMOLOGATION' &&
      (await orderRow(oh.id)).fiscal_status === 'WAITING_MARKETPLACE' &&
      (await orderRow(oh.id)).invoiced_at === null &&
      fh.invoice_id === null &&
      fh.invoice_access_key === null,
    'H1. tpAmb=2 marks homologation and withdraws the order projection',
  );
  ok(
    (
      await db.query(
        "SELECT 1 FROM fiscal_document_events WHERE order_id=$1 AND action='HOMOLOGATION_WITHDRAWN'",
        [oh.id],
      )
    ).length === 1 &&
      (
        await db.query(
          "SELECT 1 FROM order_status_history WHERE order_id=$1 AND new_fiscal_status='WAITING_MARKETPLACE' AND previous_fiscal_status='AUTHORIZED'",
          [oh.id],
        )
      ).length === 1,
    'H1. withdrawal audited in fiscal events and order history',
  );
  await sync(companyA, oh.id);
  ok(
    (await orderRow(oh.id)).fiscal_status === 'WAITING_MARKETPLACE',
    'H1. a later query does not project the homologation invoice again',
  );
  // Production reported by the marketplace, homologation XML: refused.
  const op = await order(connA, '5000000000000010');
  invoices.set('5000000000000010', {
    ...authorized('XINV-P', key(1)),
    attributes: {
      ...authorized('XINV-P', key(1)).attributes,
      environment_type: 'production',
    },
  });
  const dp = (await sync(companyA, op.id)).documentId;
  xmls.set('XINV-P', nfe(key(1), key(1), 2));
  x = await xml.fetchAndStore(companyA, dp, RECON);
  ok(
    x.error?.code === 'XML_INVALID' &&
      (await docRow(dp)).environment === 'PRODUCTION' &&
      (await docRow(dp)).xml_storage_key === null &&
      (await orderRow(op.id)).fiscal_status === 'AUTHORIZED',
    'H1. XML from another environment rejected, authorization kept',
  );

  // 7. Other company: document invisible.
  const b1 = await order(connB, '5000000000000071');
  invoices.set('5000000000000071', authorized('XINV-B', key(8), '900000002'));
  const db1 = (await sync(companyB, b1.id)).documentId;
  thrown = null;
  try {
    await xml.fetchAndStore(companyA, db1, RECON);
  } catch (e) {
    thrown = e;
  }
  ok(thrown?.status === 404, '7. XML of another company not reachable');

  // HTTP download.
  const { Test } = require('@nestjs/testing');
  const { ValidationPipe, UnauthorizedException } = require('@nestjs/common');
  const { CompanyGuard } = require('../../src/companies/guards/company.guard');
  const { CompaniesService } = require('../../src/companies/companies.service');
  const { JwtAuthGuard } = require('../../src/auth/guards/jwt-auth.guard');
  const {
    FiscalDocumentsController,
  } = require('../../src/fiscal/fiscal-documents.controller');
  const {
    FiscalPermissionsGuard,
  } = require('../../src/fiscal/fiscal-permissions');
  const mod = await Test.createTestingModule({
    controllers: [FiscalDocumentsController],
    providers: [
      {
        provide: require('../../src/fiscal/fiscal-issuance.service')
          .FiscalIssuanceService,
        useValue: {},
      },
      {
        provide: require('../../src/fiscal/fiscal-issuance-request.service')
          .FiscalIssuanceRequestService,
        useValue: { status: async () => ({ enabled: false, attempt: null }) },
      },
      { provide: DataSource, useValue: db },
      { provide: FiscalDocumentsService, useValue: docs },
      { provide: FiscalXmlService, useValue: xml },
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
  const get = (p, companyId = companyA, auth = true) =>
    fetch(`http://127.0.0.1:${port}/api${p}`, {
      headers: {
        ...(auth ? { Authorization: 'Bearer fiscal-test-only' } : {}),
        'X-Company-Id': companyId,
      },
    });
  ok(
    (await get(`/fiscal/documents/${d1}/xml`, companyA, false)).status === 401,
    '8. download requires authentication',
  );
  ok(
    (await get(`/fiscal/documents/${d1}/xml`)).status === 403,
    '8. VIEWER cannot download XML by default',
  );
  const membership = (role) =>
    db.query(
      'UPDATE company_members SET role=$3 WHERE company_id=$1 AND user_id=$2',
      [companyA, user, role],
    );
  await db.query(
    "INSERT INTO fiscal_permission_overrides(company_id,user_id,permission,allowed) VALUES($1,$2,'fiscal.documents.download_xml',true)",
    [companyA, user],
  );
  ok(
    (await get(`/fiscal/documents/${d1}/xml`)).status === 200,
    '8. explicit permission override allows a VIEWER',
  );
  await db.query('DELETE FROM fiscal_permission_overrides WHERE user_id=$1', [
    user,
  ]);
  await membership('BILLING');
  let res = await get(`/fiscal/documents/${d1}/xml`);
  let body = await res.text();
  ok(
    res.status === 200 &&
      body === nfe(key(4)) &&
      res.headers.get('content-type').startsWith('application/xml') &&
      res.headers.get('content-disposition') ===
        `attachment; filename="NFe${key(4)}.xml"` &&
      res.headers.get('cache-control') === 'no-store' &&
      res.headers.get('x-content-type-options') === 'nosniff',
    '9. owner downloads the decrypted XML as an attachment, not cached',
  );
  const downloads = await events(d1, 'XML_DOWNLOADED');
  ok(
    downloads.length === 2 && downloads.every((e) => e.performed_by === user),
    '9. download audited with its author',
  );
  ok(
    (await get(`/fiscal/documents/${db1}/xml`)).status === 404,
    '10. document of another company hidden',
  );
  ok(
    (await get(`/fiscal/documents/${db1}/xml`, companyB)).status === 403,
    '10. spoofed company header denied',
  );
  ok(
    (await get('/fiscal/documents/../../etc/passwd/xml')).status === 404 &&
      (await get('/fiscal/documents/not-a-uuid/xml')).status === 400,
    '10. only document ids are accepted, never paths',
  );
  ok(
    (await get(`/fiscal/documents/${d3}/xml`)).status === 409,
    '11. not authorized document refused',
  );

  // 12. Tampered file: fetched again from the marketplace.
  const file = path.join(storageDir, (await docRow(d1)).xml_storage_key);
  const tampered = await fs.readFile(file);
  tampered[tampered.length - 2] ^= 1;
  await fs.writeFile(file, tampered);
  res = await get(`/fiscal/documents/${d1}/xml`);
  body = await res.text();
  ok(
    res.status === 200 &&
      body === nfe(key(4)) &&
      (await events(d1, 'XML_INTEGRITY_FAILED')).length === 1 &&
      (await events(d1, 'XML_STORED')).length === 2,
    '12. tampered file detected and replaced by the marketplace copy',
  );
  await fs.rm(file);
  xmls.set(
    'XINV-1',
    new MarketplaceConnectorError('PROVIDER_UNAVAILABLE', 'x', true, 503),
  );
  res = await get(`/fiscal/documents/${d1}/xml`);
  ok(res.status === 503, '12. missing file and marketplace down: 503');

  // 13. On-demand retrieval when the job has not run yet.
  xmls.set('XINV-2', nfe(key(5)));
  res = await get(`/fiscal/documents/${d2}/xml`);
  ok(
    res.status === 200 && (await res.text()) === nfe(key(5)),
    '13. download fetches a pending XML on demand',
  );

  // 14. Canceled after storage: XML still served from storage.
  invoices.set('5000000000000002', {
    ...authorized('XINV-2', key(5)),
    status: 'canceled',
  });
  await sync(companyA, o2.id);
  xmls.delete('XINV-2');
  res = await get(`/fiscal/documents/${d2}/xml`);
  ok(
    (await docRow(d2)).status === 'CANCELED' && res.status === 200,
    '14. stored XML of a canceled invoice still downloadable',
  );

  // Order view shows XML events and storage state.
  const view = await docs.orderView(companyA, o1.id);
  ok(
    view.documents[0].xmlStored === true &&
      view.events.some((e) => e.action === 'XML_DOWNLOADED') &&
      view.capabilities.DOWNLOAD_XML.implemented,
    'order view shows XML state, events and capability',
  );

  await fs.rm(storageDir, { recursive: true, force: true });
  console.log('ALL FISCAL XML CHECKS PASSED:', checks);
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
