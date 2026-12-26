// FISCAL 5: read-only invoice query at Mercado Livre, with sanitized fixtures and a stubbed
// HTTP client. Disposable local PostgreSQL only; nothing reaches the marketplace.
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
const name = 'fiscal_documents_test_' + randomUUID().replace(/-/g, '');
const admin = new Client({ connectionString: url });
let db, httpApp, queue, worker;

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

  // Rollback of both FISCAL 5 migrations (and any later one), then reapply.
  const lastMigration = async () =>
    (await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1'))[0]
      .name;
  while ((await lastMigration()) !== 'CreateFiscalDocuments1800000001400')
    await db.undoLastMigration();
  await db.undoLastMigration();
  ok(
    (await db.query("SELECT to_regclass('fiscal_documents') AS t"))[0].t ===
      null,
    'migration down drops fiscal documents tables',
  );
  await db.undoLastMigration();
  await db.runMigrations();
  ok(
    (await db.query("SELECT to_regclass('fiscal_documents') AS t"))[0].t !==
      null,
    'migrations up recreate fiscal documents and status',
  );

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

  // Stubbed Mercado Livre: answers per external order id; records every call.
  const {
    MarketplaceConnectorError,
  } = require('../../src/marketplace-connectors/core/marketplace-errors');
  const answers = new Map();
  const calls = [];
  const api = {
    getOrderInvoice: async (token, seller, orderId) => {
      calls.push({ token, seller, orderId });
      const a = answers.get(orderId);
      if (!a)
        throw new MarketplaceConnectorError(
          'RESOURCE_NOT_FOUND',
          'not found',
          false,
          404,
        );
      if (a instanceof Error) throw a;
      return JSON.parse(JSON.stringify(a));
    },
  };
  let tokenError = null;
  const credentials = {
    accessToken: async () => {
      if (tokenError) throw tokenError;
      return 'test-token';
    },
  };
  const {
    MercadoLivreFiscalProvider,
  } = require('../../src/fiscal/providers/mercado-livre-fiscal.provider');
  const {
    FiscalProviderRegistry,
  } = require('../../src/fiscal/providers/fiscal-provider.registry');
  const {
    FiscalDocumentsService,
  } = require('../../src/fiscal/fiscal-documents.service');
  const { FiscalSyncSource } = require('../../src/fiscal/fiscal-sync.jobs');
  const docs = new FiscalDocumentsService(
    db,
    new FiscalProviderRegistry(new MercadoLivreFiscalProvider(api)),
    credentials,
  );
  const sync = (
    companyId,
    orderId,
    source = FiscalSyncSource.RECONCILIATION,
    extra = {},
  ) => docs.syncOrder(companyId, orderId, { source, ...extra });

  const KEY = '3'.repeat(44);
  const authorized = (id, extra = {}) => ({
    id,
    status: 'authorized',
    transaction_status: 'authorized',
    invoice_number: 101,
    invoice_series: '1',
    issued_date: '2026-12-15T10:00:00Z',
    attributes: {
      invoice_key: KEY,
      protocol: '135260000000001',
      authorization_date: '2026-12-15T10:01:00Z',
      xml_location: `/users/900000001/invoices/documents/xml/${id}/authorized`,
    },
    fiscal_data: { transaction_type: 'sale' },
    errors: [],
    recipient: { identifications: { cnpj: '99999999000199' } },
    ...extra,
  });
  const fiscalRow = async (orderId) =>
    (
      await db.query('SELECT * FROM order_fiscal_data WHERE order_id=$1', [
        orderId,
      ])
    )[0];
  const orderRow = async (orderId) =>
    (await db.query('SELECT * FROM orders WHERE id=$1', [orderId]))[0];
  const docCount = async (companyId) =>
    (
      await db.query(
        'SELECT count(*)::int n FROM fiscal_documents WHERE company_id=$1',
        [companyId],
      )
    )[0].n;

  // 1. No invoice yet.
  const o1 = await order(connA, '4000000000000001');
  let r = await sync(companyA, o1.id);
  ok(
    r.outcome === 'NOT_FOUND' && r.fiscalStatus === 'WAITING_MARKETPLACE',
    '1. order without invoice waits for the marketplace',
  );
  ok(
    (await orderRow(o1.id)).fiscal_status === 'WAITING_MARKETPLACE' &&
      (await fiscalRow(o1.id)).last_checked_at,
    '1. projection and last check recorded',
  );
  ok(
    calls.at(-1).seller === '900000001' &&
      calls.at(-1).orderId === '4000000000000001' &&
      calls.at(-1).token === 'test-token',
    'query uses the connection seller and the external order id',
  );
  ok(
    (await docCount(companyA)) === 0,
    '1. no document created without invoice',
  );

  // 2. Authorized invoice.
  answers.set('4000000000000001', authorized('INV-1'));
  r = await sync(companyA, o1.id);
  let f = await fiscalRow(o1.id);
  let o = await orderRow(o1.id);
  const [d1] = await db.query('SELECT * FROM fiscal_documents WHERE id=$1', [
    r.documentId,
  ]);
  ok(
    r.outcome === 'FOUND' &&
      o.fiscal_status === 'AUTHORIZED' &&
      f.fiscal_status === 'AUTHORIZED',
    '2. authorized invoice marks the order',
  );
  ok(
    f.invoice_id === d1.id &&
      f.invoice_access_key === KEY &&
      f.invoice_number === '101' &&
      f.invoice_series === '1',
    '2. number, series and key projected',
  );
  ok(
    d1.protocol === '135260000000001' &&
      d1.authorized_at.toISOString() === '2026-12-15T10:01:00.000Z' &&
      d1.xml_available === true,
    '2. protocol, authorization date and XML availability stored',
  );
  ok(
    o.invoiced_at && o.invoiced_at.toISOString() === '2026-12-15T10:01:00.000Z',
    '2. order invoiced_at set from authorization',
  );
  ok(
    (
      await db.query(
        "SELECT count(*)::int n FROM order_status_history WHERE order_id=$1 AND source='FISCAL' AND new_fiscal_status='AUTHORIZED'",
        [o1.id],
      )
    )[0].n === 1,
    '2. fiscal change in order history',
  );
  ok(
    !JSON.stringify(
      await db.query(
        'SELECT details FROM fiscal_document_events WHERE company_id=$1',
        [companyA],
      ),
    ).includes('99999999000199'),
    'raw payload with recipient document is not stored',
  );

  // 11. Repeated sync is idempotent.
  const before = {
    doc: (
      await db.query('SELECT version FROM fiscal_documents WHERE id=$1', [
        d1.id,
      ])
    )[0].version,
    history: (
      await db.query(
        'SELECT count(*)::int n FROM order_status_history WHERE order_id=$1',
        [o1.id],
      )
    )[0].n,
  };
  for (let i = 0; i < 3; i++) await sync(companyA, o1.id);
  ok(
    (await docCount(companyA)) === 1 &&
      (
        await db.query('SELECT version FROM fiscal_documents WHERE id=$1', [
          d1.id,
        ])
      )[0].version === before.doc,
    '11. repeated queries keep one document and version',
  );
  ok(
    (
      await db.query(
        'SELECT count(*)::int n FROM order_status_history WHERE order_id=$1',
        [o1.id],
      )
    )[0].n === before.history,
    '11. repeated queries add no history',
  );

  // 12. Late or regressing answers do not undo an authorization.
  answers.set('4000000000000001', {
    ...authorized('INV-1'),
    status: 'processing',
    attributes: {},
  });
  await sync(companyA, o1.id);
  f = await fiscalRow(o1.id);
  ok(
    f.fiscal_status === 'AUTHORIZED' && f.invoice_access_key === KEY,
    '12. processing after authorized is ignored',
  );
  ok(
    (
      await db.query(
        "SELECT count(*)::int n FROM fiscal_document_events WHERE fiscal_document_id=$1 AND action='REGRESSION_IGNORED'",
        [d1.id],
      )
    )[0].n === 1,
    '12. ignored regression recorded',
  );

  // 9. Re-import keeps the invoice.
  await importer.ingestMarketplace(
    connA,
    external('4000000000000001', '2026-12-16T10:00:00Z', {
      shippingStatus: 'delivered',
    }),
  );
  f = await fiscalRow(o1.id);
  o = await orderRow(o1.id);
  ok(
    f.fiscal_status === 'AUTHORIZED' &&
      f.invoice_id === d1.id &&
      f.invoice_access_key === KEY &&
      o.fiscal_status === 'AUTHORIZED',
    '9. re-import preserves invoice data',
  );

  // Cancellation is the only move after authorization.
  answers.set('4000000000000001', {
    ...authorized('INV-1'),
    status: 'canceled',
    attributes: { invoice_key: KEY, cancellation_date: '2026-12-16T12:00:00Z' },
  });
  await sync(companyA, o1.id);
  ok(
    (await fiscalRow(o1.id)).fiscal_status === 'CANCELED' &&
      (await orderRow(o1.id)).fiscal_status === 'CANCELED',
    'authorized invoice can become canceled',
  );
  answers.set('4000000000000001', authorized('INV-1'));
  await sync(companyA, o1.id);
  ok(
    (await fiscalRow(o1.id)).fiscal_status === 'CANCELED',
    'canceled is final',
  );

  // 3. Rejected invoice with sanitized error.
  const o3 = await order(connA, '4000000000000003');
  answers.set('4000000000000003', {
    id: 'INV-3',
    status: 'rejected',
    attributes: {},
    fiscal_data: { transaction_type: 'sale' },
    errors: [
      { code: '14', description: 'CPF do destinatário 12345678901 inválido' },
    ],
  });
  r = await sync(companyA, o3.id);
  const [d3] = await db.query('SELECT * FROM fiscal_documents WHERE id=$1', [
    r.documentId,
  ]);
  ok(
    r.fiscalStatus === 'REJECTED' &&
      d3.last_error_code === '14' &&
      d3.last_error_message.includes('CPF do destinatário') &&
      !d3.last_error_message.includes('12345678901'),
    '3. rejection stored with sanitized message',
  );
  ok(
    (await fiscalRow(o3.id)).invoice_access_key === null,
    '3. rejected invoice has no key',
  );
  answers.set(
    '4000000000000003',
    authorized('INV-3', {
      attributes: {
        invoice_key: '4'.repeat(44),
        authorization_date: '2026-12-15T11:00:00Z',
      },
    }),
  );
  await sync(companyA, o3.id);
  ok(
    (await fiscalRow(o3.id)).fiscal_status === 'AUTHORIZED',
    '3. rejected invoice authorized after correction',
  );

  // Authorized without a valid key is not treated as authorized.
  const o3b = await order(connA, '4000000000000031');
  answers.set(
    '4000000000000031',
    authorized('INV-31', { attributes: { invoice_key: 'abc' } }),
  );
  ok(
    (await sync(companyA, o3b.id)).fiscalStatus === 'PROCESSING',
    'authorized without a valid access key stays processing',
  );

  // Non-sale documents are kept but not projected.
  const o3c = await order(connA, '4000000000000032');
  answers.set(
    '4000000000000032',
    authorized('INV-32', {
      fiscal_data: { transaction_type: 'credit_note' },
      attributes: { invoice_key: '5'.repeat(44) },
    }),
  );
  await sync(companyA, o3c.id);
  ok(
    (await fiscalRow(o3c.id)).fiscal_status === 'NOT_ISSUED' &&
      (await fiscalRow(o3c.id)).invoice_id === null,
    'credit note does not mark the order as invoiced',
  );

  // 13. Two orders of the same pack share one invoice.
  const p1 = await order(connA, '4000000000000041'),
    p2 = await order(connA, '4000000000000042');
  answers.set(
    '4000000000000041',
    authorized('INV-PACK', { attributes: { invoice_key: '6'.repeat(44) } }),
  );
  answers.set(
    '4000000000000042',
    authorized('INV-PACK', { attributes: { invoice_key: '6'.repeat(44) } }),
  );
  await sync(companyA, p1.id);
  await sync(companyA, p2.id);
  const packDocs = await db.query(
    "SELECT id FROM fiscal_documents WHERE external_invoice_id='INV-PACK'",
  );
  const packLinks = await db.query(
    'SELECT order_id FROM fiscal_document_orders WHERE fiscal_document_id=$1',
    [packDocs[0].id],
  );
  ok(
    packDocs.length === 1 && packLinks.length === 2,
    '13. one invoice linked to both orders of the cart',
  );
  ok(
    (await fiscalRow(p1.id)).invoice_id === packDocs[0].id &&
      (await fiscalRow(p2.id)).invoice_id === packDocs[0].id,
    '13. both orders point to the shared invoice',
  );

  // 10. Concurrent triggers (webhook-like and reconciliation) on the same order.
  const c1 = await order(connA, '4000000000000051');
  answers.set(
    '4000000000000051',
    authorized('INV-51', { attributes: { invoice_key: '7'.repeat(44) } }),
  );
  await Promise.all([
    sync(companyA, c1.id, FiscalSyncSource.RECONCILIATION),
    sync(companyA, c1.id, FiscalSyncSource.BILLING_OUTBOX),
    sync(companyA, c1.id),
  ]);
  ok(
    (
      await db.query(
        "SELECT count(*)::int n FROM fiscal_documents WHERE external_invoice_id='INV-51'",
      )
    )[0].n === 1 &&
      (
        await db.query(
          'SELECT count(*)::int n FROM fiscal_document_orders WHERE order_id=$1',
          [c1.id],
        )
      )[0].n === 1,
    '10. concurrent queries create one document and one link',
  );
  ok(
    (
      await db.query(
        "SELECT count(*)::int n FROM order_status_history WHERE order_id=$1 AND source='FISCAL'",
        [c1.id],
      )
    )[0].n === 1,
    '10. concurrent queries record one fiscal change',
  );

  // 14. Expired token that cannot be refreshed.
  const t1 = await order(connA, '4000000000000061');
  tokenError = new MarketplaceConnectorError(
    'REAUTH_REQUIRED',
    'A conta precisa ser reconectada. APP_USR-123-abc',
    false,
    401,
  );
  r = await sync(companyA, t1.id, FiscalSyncSource.RECONCILIATION, {
    throwRetryable: true,
  });
  f = await fiscalRow(t1.id);
  ok(
    r.outcome === 'ERROR' &&
      r.error.code === 'REAUTH_REQUIRED' &&
      f.fiscal_status === 'NOT_ISSUED' &&
      f.last_error_code === 'REAUTH_REQUIRED',
    '14. expired token recorded without changing status or retrying',
  );
  ok(
    !f.last_error_message.includes('APP_USR'),
    '14. token never stored in error message',
  );
  tokenError = null;

  // 15. Rate limit: manual answer explains, queue mode retries.
  answers.set(
    '4000000000000061',
    new MarketplaceConnectorError(
      'RATE_LIMITED',
      'Limite temporário',
      true,
      429,
      null,
      30,
    ),
  );
  r = await sync(companyA, t1.id);
  ok(
    r.outcome === 'ERROR' &&
      r.error.retryable &&
      r.error.retryAfterSeconds === 30,
    '15. rate limit reported with retry time',
  );
  await assert.rejects(
    () =>
      sync(companyA, t1.id, FiscalSyncSource.RECONCILIATION, {
        throwRetryable: true,
      }),
    /Limite/,
  );
  checks++;
  console.log('PASS 15. queue mode rethrows rate limit for retry');
  answers.delete('4000000000000061');

  // H1. Homologation invoice reported by the marketplace: kept, not projected.
  const h1 = await order(connA, '4000000000000101');
  answers.set(
    '4000000000000101',
    authorized('INV-H1', {
      attributes: {
        ...authorized('INV-H1').attributes,
        invoice_key: '12'.repeat(22),
        environment_type: 'homologation',
      },
    }),
  );
  r = await sync(companyA, h1.id);
  ok(
    r.outcome === 'FOUND' &&
      r.fiscalStatus === 'WAITING_MARKETPLACE' &&
      (await orderRow(h1.id)).fiscal_status === 'WAITING_MARKETPLACE' &&
      (await fiscalRow(h1.id)).invoice_id === null,
    'H1. homologation invoice does not mark the order as authorized',
  );
  const [hd] = await db.query('SELECT * FROM fiscal_documents WHERE id=$1', [
    r.documentId,
  ]);
  ok(
    hd.status === 'AUTHORIZED' && hd.environment === 'HOMOLOGATION',
    'H1. homologation document kept with its environment',
  );
  // An order projected before the environment was reported is corrected.
  const h2 = await order(connA, '4000000000000102');
  answers.set(
    '4000000000000102',
    authorized('INV-H2', {
      attributes: {
        ...authorized('INV-H2').attributes,
        invoice_key: '13'.repeat(22),
      },
    }),
  );
  await sync(companyA, h2.id);
  ok(
    (await orderRow(h2.id)).fiscal_status === 'AUTHORIZED',
    'H1. unknown environment projected as authorized',
  );
  answers.set(
    '4000000000000102',
    authorized('INV-H2', {
      attributes: {
        ...authorized('INV-H2').attributes,
        invoice_key: '13'.repeat(22),
        environment_type: 'homologation',
      },
    }),
  );
  await sync(companyA, h2.id);
  ok(
    (await orderRow(h2.id)).fiscal_status === 'WAITING_MARKETPLACE' &&
      (await fiscalRow(h2.id)).invoice_id === null &&
      (
        await db.query(
          "SELECT 1 FROM fiscal_document_events WHERE order_id=$1 AND action='HOMOLOGATION_WITHDRAWN'",
          [h2.id],
        )
      ).length === 1,
    'H1. later homologation report withdraws the projection',
  );

  // 5. Channel without fiscal integration.
  const s1 = await order(connShopee, 'SHOP-1');
  const callsBefore = calls.length;
  r = await sync(companyA, s1.id);
  ok(
    r.outcome === 'UNSUPPORTED' && calls.length === callsBefore,
    '5. channel without invoice query is not called',
  );

  // 8. Other company.
  const b1 = await order(connB, '4000000000000071');
  await assert.rejects(() => sync(companyA, b1.id), /não encontrado/);
  checks++;
  console.log('PASS 8. order of another company is hidden');
  await assert.rejects(() => docs.orderView(companyA, b1.id), /não encontrado/);
  checks++;
  console.log('PASS 8. fiscal view of another company is hidden');

  // 4. Reconciliation: on by default on Mercado Livre, off when turned off,
  // never on channels without invoice lookup.
  const due = async () =>
    (await docs.reconciliationCandidates(100)).map((x) => x.orderId);
  const w1 = await order(connA, '4000000000000081');
  const s2 = await order(connShopee, 'SHOP-2');
  let dueNow = await due();
  ok(
    dueNow.includes(w1.id) && !dueNow.includes(s2.id),
    '4. Mercado Livre without a declaration is looked up by default; Shopee is not',
  );
  const setting = await create('fiscal_channel_settings', {
    company_id: companyA,
    sales_channel_connection_id: connA.id,
    provider: 'MERCADO_LIVRE_FATURADOR',
    invoicing_status: 'NOT_ENABLED',
  });
  ok(
    !(await due()).includes(w1.id),
    '4. no reconciliation once the account is turned off',
  );
  await db.query(
    `UPDATE fiscal_channel_settings SET invoicing_status='UNKNOWN' WHERE id=$1`,
    [setting.id],
  );
  ok(
    (await due()).includes(w1.id),
    '4. an UNKNOWN declaration falls back to the default (on)',
  );
  await db.query(
    `UPDATE fiscal_channel_settings SET invoicing_status='ENABLED' WHERE id=$1`,
    [setting.id],
  );
  dueNow = await due();
  const list = dueNow;
  ok(
    list.includes(w1.id) && !list.includes(o1.id) && !list.includes(p1.id),
    '4. reconciliation picks open orders and skips final ones',
  );
  await sync(companyA, w1.id);
  ok(
    !(await due()).includes(w1.id),
    '4. recently checked order waits for the next window',
  );

  // Billing outbox handoff.
  await db.query(
    `INSERT INTO order_billing_outbox(company_id,order_id,correlation_id,status,payload) VALUES($1,$2,$3,'PENDING','{}') ON CONFLICT DO NOTHING`,
    [companyA, w1.id, randomUUID()],
  );
  const taken = await docs.takeBillingOutbox(10);
  ok(
    taken.length === 1 &&
      taken[0].orderId === w1.id &&
      (await docs.takeBillingOutbox(10)).length === 0,
    'billing outbox rows handed off once',
  );

  // Listing with filters.
  const listed = await docs.list(companyA, { status: 'AUTHORIZED' });
  ok(
    listed.data.length >= 3 &&
      listed.data.every((d) => d.status === 'AUTHORIZED') &&
      listed.data.find((d) => d.externalInvoiceId === 'INV-PACK').orders
        .length === 2,
    'document list filters by status and shows linked orders',
  );
  ok(
    (await docs.list(companyB, {})).data.length === 0,
    'document list isolated by company',
  );
  ok(
    (await docs.list(companyA, { orderNumber: '4000000000000041' })).data
      .length === 1,
    'document list filters by order number',
  );

  // HTTP: permissions and throttle.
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
      {
        provide: require('../../src/fiscal/fiscal-xml.service')
          .FiscalXmlService,
        useValue: {},
      },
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
  const request = (path, method = 'GET', companyId = companyA, auth = true) =>
    fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: 'Bearer fiscal-test-only' } : {}),
        'X-Company-Id': companyId,
      },
    });
  ok(
    (await request(`/fiscal/orders/${o1.id}`, 'GET', companyA, false))
      .status === 401,
    '18. missing authentication denied',
  );
  let res = await request(`/fiscal/orders/${p1.id}`);
  const view = await res.json();
  ok(
    res.status === 200 &&
      view.fiscal.accessKey === '6'.repeat(44) &&
      view.documents.length === 1 &&
      view.capabilities.QUERY_INVOICE.implemented &&
      !view.capabilities.REQUEST_ISSUANCE.implemented,
    '17. VIEWER reads the fiscal section, issuing stays unavailable',
  );
  ok(
    (await request(`/fiscal/orders/${p1.id}/sync`, 'POST')).status === 403,
    '18. VIEWER cannot trigger a query',
  );
  ok(
    (await request(`/fiscal/orders/${b1.id}`)).status === 404,
    '8. HTTP order of another company hidden',
  );
  ok(
    (await request(`/fiscal/orders/${b1.id}`, 'GET', companyB)).status === 403,
    '8. HTTP spoofed company header denied',
  );
  await db.query(
    "UPDATE company_members SET role='BILLING' WHERE company_id=$1 AND user_id=$2",
    [companyA, user],
  );
  const fresh = await order(connA, '4000000000000091');
  res = await request(`/fiscal/orders/${fresh.id}/sync`, 'POST');
  ok(
    res.status === 200 && (await res.json()).outcome === 'NOT_FOUND',
    'BILLING can trigger a manual query',
  );
  ok(
    (await request(`/fiscal/orders/${fresh.id}/sync`, 'POST')).status === 429,
    'manual query throttled',
  );
  ok(
    (await request('/fiscal/documents?status=NOPE')).status === 400,
    'invalid filter rejected',
  );
  const events = await db.query(
    "SELECT performed_by FROM fiscal_document_events WHERE order_id=$1 AND source='MANUAL'",
    [fresh.id],
  );
  ok(
    events.length === 1 && events[0].performed_by === user,
    'manual query audited with its author',
  );

  // One-off lookup of orders older than 30 days, through a real Redis queue.
  const {
    oldOrdersToQuery,
    oldInvoicesWithoutXml,
    enqueueBackfill,
  } = require('../../src/fiscal/fiscal-backfill');
  const {
    FiscalSyncProcessor,
    FiscalSyncQueueService,
  } = require('../../src/fiscal/fiscal-sync.processor');
  const { Queue, Worker } = require('bullmq');
  const old = async (conn, id, days = 60, set = {}) => {
    const o = await order(conn, id);
    const patch = {
      purchased_at: new Date(Date.now() - days * 86400000),
      ...set,
    };
    const keys = Object.keys(patch);
    await db.query(
      `UPDATE orders SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1`,
      [o.id, ...Object.values(patch)],
    );
    return o;
  };
  const connOld = await connect(companyA, ml, '900000010');
  const connOff = await connect(companyA, ml, '900000011');
  const connDown = await connect(companyA, ml, '900000012');
  await create('fiscal_channel_settings', {
    company_id: companyA,
    sales_channel_connection_id: connOff.id,
    invoicing_status: 'NOT_ENABLED',
  });
  const found = await old(connOld, '4000000000000201');
  const missing = await old(connOld, '4000000000000202', 400);
  const failing = await old(connOld, '4000000000000203');
  await old(connOld, '4000000000000204', 5);
  await old(connOld, '4000000000000205', 60, { status: 'CANCELED' });
  await old(connOld, '4000000000000206', 60, { payment_status: 'PENDING' });
  const checked = await old(connOld, '4000000000000207');
  await sync(companyA, checked.id);
  const noRow = await old(connOld, '4000000000000208');
  await db.query('DELETE FROM order_fiscal_data WHERE order_id=$1', [noRow.id]);
  await old(connOff, '4000000000000209');
  await old(connDown, '4000000000000210');
  await db.query(
    "UPDATE sales_channel_connections SET status='DISCONNECTED' WHERE id=$1",
    [connDown.id],
  );
  const pending = async () =>
    (await oldOrdersToQuery(db, ['MERCADO_LIVRE']))
      .filter((o) =>
        [connOld.id, connOff.id, connDown.id].includes(o.connectionId),
      )
      .sort((a, b) => a.orderId.localeCompare(b.orderId));
  const ids = (rows) =>
    rows
      .map((o) => o.orderId ?? o.id)
      .sort()
      .join();
  const firstPass = await pending();
  ok(
    ids(firstPass) === ids([found, missing, failing, noRow]),
    'backfill: only old, paid, never queried orders of active accounts',
  );
  ok(
    (await oldOrdersToQuery(db, ['MERCADO_LIVRE'], connOff.id)).length === 0,
    'backfill: account filter does not bypass a disabled account',
  );
  const runReport = () =>
    require('node:child_process').execFileSync(
      process.execPath,
      [
        '-r',
        'ts-node/register/transpile-only',
        __dirname + '/../../src/database/backfill-old-invoices.ts',
        '--connection-id',
        connOld.id,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DB_HOST: target.hostname,
          DB_PORT: target.port || '5432',
          DB_NAME: name,
          DB_USER: decodeURIComponent(target.username),
          DB_PASSWORD: decodeURIComponent(target.password),
        },
      },
    );
  const report = runReport();
  ok(
    report.includes('Pedidos a consultar: 4') &&
      report.includes('Nada foi alterado') &&
      (await pending()).length === 4,
    'backfill: the command only reports without --apply',
  );
  answers.set(
    '4000000000000201',
    authorized(9101, {
      attributes: {
        invoice_key: '9'.repeat(44),
        protocol: '135260000009101',
        authorization_date: '2026-10-15T10:01:00Z',
        xml_location: '/users/900000010/invoices/documents/xml/9101/authorized',
      },
    }),
  );
  answers.set(
    '4000000000000203',
    new MarketplaceConnectorError('PROVIDER_UNAVAILABLE', 'fora do ar', true),
  );
  const connection = {
    host: '127.0.0.1',
    port: Number(process.env.WEBHOOK_TEST_REDIS_PORT || 6379),
  };
  const queueName = 'fiscal-backfill-' + name;
  queue = new Queue(queueName, {
    connection,
  });
  const processor = new FiscalSyncProcessor(docs, null, null);
  worker = new Worker(queueName, (job) => processor.process(job), {
    connection,
    concurrency: 2,
  });
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const n = await queue.getJobCounts('waiting', 'active', 'delayed');
      if (!n.waiting && !n.active && !n.delayed) return;
      // Skip the retry backoff of the failing order.
      for (const job of await queue.getDelayed())
        await job.promote().catch(() => {});
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error('backfill queue did not settle');
  };
  await enqueueBackfill(queue, firstPass, [], 10);
  await settle();
  ok(
    (await orderRow(found.id)).fiscal_status === 'AUTHORIZED' &&
      (await orderRow(missing.id)).fiscal_status === 'WAITING_MARKETPLACE' &&
      (await orderRow(noRow.id)).fiscal_status === 'WAITING_MARKETPLACE',
    'backfill: invoices recorded through the queue',
  );
  ok(
    ids(await pending()) === failing.id,
    'backfill: a second run covers only the failed lookup',
  );
  const failed = await queue.getJob(`fiscal-sync-${failing.id}`);
  ok(await failed?.isFailed(), 'backfill: exhausted lookup stays failed');
  answers.delete('4000000000000203');
  await enqueueBackfill(queue, await pending(), [], 10);
  await settle();
  ok(
    (await pending()).length === 0 &&
      (await orderRow(failing.id)).fiscal_status === 'WAITING_MARKETPLACE',
    'backfill: running again retries the failed lookup',
  );
  // Automatic lookup: an order that exhausted its attempts is queried again.
  const jobs = new FiscalSyncQueueService(queue);
  const outage = await order(connOld, '4000000000000211');
  answers.set(
    '4000000000000211',
    new MarketplaceConnectorError('PROVIDER_UNAVAILABLE', 'fora do ar', true),
  );
  const lookup = () =>
    jobs.enqueue(companyA, outage.id, FiscalSyncSource.RECONCILIATION);
  await lookup();
  await settle();
  ok(
    await (await queue.getJob(`fiscal-sync-${outage.id}`))?.isFailed(),
    'automatic lookup exhausts its attempts during an outage',
  );
  answers.delete('4000000000000211');
  await lookup();
  await settle();
  ok(
    (await orderRow(outage.id)).fiscal_status === 'WAITING_MARKETPLACE',
    'automatic lookup resumes after an outage',
  );
  const withoutXml = await oldInvoicesWithoutXml(
    db,
    ['MERCADO_LIVRE'],
    connOld.id,
  );
  ok(
    withoutXml.length === 1 &&
      withoutXml[0].documentId === (await fiscalRow(found.id)).invoice_id,
    'backfill: old authorized invoice without XML is listed',
  );
  await worker.close();
  await enqueueBackfill(queue, [], withoutXml, 5000);
  await enqueueBackfill(queue, [], withoutXml, 5000);
  const xmlJobs = await queue.getJobs(['waiting', 'delayed', 'prioritized']);
  ok(
    xmlJobs.length === 1 &&
      xmlJobs[0].name === 'FETCH_XML' &&
      xmlJobs[0].data.source === 'BACKFILL',
    'backfill: one XML job per invoice, even when run twice',
  );

  console.log('ALL FISCAL DOCUMENT CHECKS PASSED:', checks);
})()
  .catch((e) => {
    console.error(e.message);
    console.error(e.stack?.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (httpApp) await httpApp.close();
    if (worker) await worker.close();
    if (queue) {
      await queue.obliterate({ force: true }).catch(() => {});
      await queue.close();
    }
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });
