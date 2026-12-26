// Issuing through Omni against a simulated Mercado Livre: the real HTTP client talks to a
// local server, so what is counted here is what would really be sent.
// Disposable local PostgreSQL only; nothing reaches the marketplace.
require('reflect-metadata');
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { DataSource } = require('typeorm');
const { Client } = require('pg');

const url = process.env.FISCAL_TEST_DATABASE_URL;
if (!url)
  throw Error(
    'Use FISCAL_TEST_DATABASE_URL with a disposable test PostgreSQL.',
  );
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw Error('Only local test database hosts are allowed');
const name = 'fiscal_issue_test_' + randomUUID().replace(/-/g, '');
const admin = new Client({ connectionString: url });
let db, server, httpApp;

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

  const user = (
    await create('users', { email: 'issue@example.test', name: 'Pessoa Teste' })
  ).id;
  const companyA = (await create('companies', { document: '11111111111111' }))
    .id;
  await create('company_members', {
    company_id: companyA,
    user_id: user,
    role: 'ADMIN',
    is_active: true,
  });
  const ml = await create('sales_channels', {
    code: 'MERCADO_LIVRE',
    name: 'Mercado Livre',
    type: 'MARKETPLACE',
  });
  const SELLER = '900000001';
  const conn = await create('sales_channel_connections', {
    company_id: companyA,
    sales_channel_id: ml.id,
    display_name: 'Conta',
    external_account_id: SELLER,
    status: 'CONNECTED',
    created_by_user_id: user,
  });
  let sequence = 0;
  const order = async (externalId, o = {}) => {
    const row = await create('orders', {
      company_id: companyA,
      internal_number: String(++sequence),
      sales_channel_connection_id: conn.id,
      external_order_id: externalId,
      status: 'PAID',
      payment_status: 'PAID',
      fiscal_status: 'NOT_ISSUED',
      total_amount: o.total ?? '26.78',
      purchased_at: new Date(),
    });
    await create('order_fiscal_data', {
      company_id: companyA,
      order_id: row.id,
      fiscal_status: 'NOT_ISSUED',
    });
    await create('order_shipments', {
      company_id: companyA,
      order_id: row.id,
      external_shipment_id: o.shipment ?? 'S' + externalId,
      logistic_type: 'xd_drop_off',
    });
    await create('order_items', {
      company_id: companyA,
      order_id: row.id,
      external_item_id: 'MLB' + externalId,
      sku_snapshot: 'SKU-' + externalId,
      name_snapshot: 'Item ' + externalId,
      quantity: 1,
    });
    return row.id;
  };

  // Simulated Mercado Livre.
  const invoices = new Map(); // external order id -> invoice
  const carts = new Map(); // shipment -> external order ids
  const held = new Set();
  let requests = [];
  let answer; // (orders, res) => void
  let invoiceId = 0;
  const invoice = (status, extra = {}) => ({
    id: ++invoiceId,
    status,
    transaction_status: status,
    invoice_number: 1000 + invoiceId,
    invoice_series: '1',
    issued_date: new Date().toISOString(),
    attributes: {
      invoice_key: String(invoiceId).padStart(44, '3'),
      environment_type: 'production',
      authorization_date: new Date().toISOString(),
      xml_location: '/xml/1',
    },
    fiscal_data: { transaction_type: 'sale' },
    errors: [],
    ...extra,
  });
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const issue =
    (status, extra) =>
    (orders, res, { silent = false } = {}) => {
      const created = invoice(status, extra);
      for (const id of orders) invoices.set(String(id), created);
      if (silent) res.destroy();
      else json(res, 200, created);
    };
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = req.url;
      requests.push({ method: req.method, path, body: raw });
      let m;
      if (req.method === 'POST') {
        if (path !== `/users/${SELLER}/invoices/orders`)
          return json(res, 500, { message: 'unexpected write' });
        return answer(JSON.parse(raw).orders, res);
      }
      if ((m = path.match(/^\/users\/\d+\/invoices\/orders\/(\d+)$/)))
        return invoices.has(m[1])
          ? json(res, 200, invoices.get(m[1]))
          : json(res, 404, { message: 'not found' });
      if ((m = path.match(/^\/shipments\/([^/]+)\/items$/)))
        return json(
          res,
          200,
          (carts.get(m[1]) ?? [m[1].slice(1)]).map((id) => ({
            order_id: Number(id),
            sender_id: Number(SELLER),
          })),
        );
      if ((m = path.match(/^\/shipments\/([^/]+)$/)))
        return json(res, 200, {
          id: 1,
          status: held.has(m[1]) ? 'pending' : 'ready_to_ship',
          substatus: held.has(m[1]) ? 'buffered' : 'invoice_pending',
          logistic: { type: 'xd_drop_off' },
        });
      if (path.startsWith('/can_invoice/items/'))
        return json(res, 200, { status: true });
      if (path === '/users/invoices/errors/MLB/14')
        return json(res, 200, {
          id: '14',
          display_message: 'CPF do destinatário inválido',
        });
      return json(res, 404, { message: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const posts = () => requests.filter((r) => r.method === 'POST');

  const {
    MercadoLivreApiClient,
  } = require('../../src/marketplace-connectors/mercado-livre/mercado-livre-api.client');
  const {
    MercadoLivreFiscalProvider,
  } = require('../../src/fiscal/providers/mercado-livre-fiscal.provider');
  const {
    FiscalProviderRegistry,
  } = require('../../src/fiscal/providers/fiscal-provider.registry');
  const {
    FiscalDocumentsService,
  } = require('../../src/fiscal/fiscal-documents.service');
  const {
    FiscalIssuanceService,
  } = require('../../src/fiscal/fiscal-issuance.service');
  const {
    FiscalIssuanceRequestService,
  } = require('../../src/fiscal/fiscal-issuance-request.service');
  const {
    FiscalChannelsService,
  } = require('../../src/fiscal/fiscal-channels.service');
  const { FiscalService } = require('../../src/fiscal/fiscal.service');
  const { FiscalSyncSource } = require('../../src/fiscal/fiscal-sync.jobs');
  const client = new MercadoLivreApiClient({
    get: (k) => (k === 'MERCADO_LIVRE_API_BASE_URL' ? base : undefined),
  });
  const registry = new FiscalProviderRegistry(
    new MercadoLivreFiscalProvider(client),
  );
  const credentials = { accessToken: async () => 'test-token' };
  const general = { on: false };
  const xmlJobs = [],
    lookups = [];
  const documents = new FiscalDocumentsService(db, registry, credentials, {
    scheduleXml: async (...a) => xmlJobs.push(a),
  });
  const checksService = new FiscalIssuanceService(
    db,
    registry,
    credentials,
    documents,
    general,
  );
  const service = new FiscalIssuanceRequestService(
    db,
    registry,
    credentials,
    documents,
    checksService,
    general,
    { enqueue: async (...a) => lookups.push(a) },
  );
  const channels = new FiscalChannelsService(
    new FiscalService(db),
    registry,
    general,
  );
  const request = (id, orderIds = [id], totalAmount = '26.78') =>
    service.request(companyA, id, user, { orderIds, totalAmount });
  const fiscalStatus = async (id) =>
    (
      await db.query(
        'SELECT o.fiscal_status AS o, f.fiscal_status AS f FROM orders o JOIN order_fiscal_data f ON f.order_id=o.id WHERE o.id=$1',
        [id],
      )
    )[0];
  const actions = async (id) =>
    (
      await db.query(
        'SELECT action FROM fiscal_document_events WHERE order_id=$1 ORDER BY created_at',
        [id],
      )
    ).map((e) => e.action);
  const reset = () => {
    requests = [];
    lookups.length = 0;
    xmlJobs.length = 0;
  };

  // Switches.
  answer = issue('authorized');
  const first = await order('1001');
  await assert.rejects(request(first), /desligada/);
  ok(!requests.length, 'general switch off: nothing reaches the marketplace');
  await assert.rejects(
    channels.updateIssuance(companyA, user, conn.id, {
      enabled: true,
      reason: 'teste',
    }),
    /desligada no servidor/,
  );
  ok(true, 'the account cannot be turned on with the general switch off');
  general.on = true;
  await assert.rejects(request(first), /desligada/);
  ok(!requests.length, 'account switch off: nothing reaches the marketplace');
  let checked = await checksService.check(companyA, first, user);
  ok(
    checked.situation === 'READY' && checked.canIssue === false,
    'a ready order is not offered to issue with the account off',
  );
  const channel = await channels.updateIssuance(companyA, user, conn.id, {
    enabled: true,
    reason: 'Piloto de teste',
  });
  const [audit] = await db.query(
    "SELECT reason, new_data FROM fiscal_audit_logs WHERE entity_type='FISCAL_CHANNEL_SETTING'",
  );
  ok(
    channel.issuance.enabled &&
      channel.invoicingStatus === 'ENABLED' &&
      channel.capabilities.REQUEST_ISSUANCE.implemented === false &&
      audit.reason === 'Piloto de teste' &&
      audit.new_data.issuanceEnabled === true,
    'turning the account on is audited and keeps the automatic lookup',
  );

  // Authorized at once.
  reset();
  checked = await checksService.check(companyA, first, user);
  ok(
    checked.canIssue &&
      checked.invoice.totalAmount === '26.78' &&
      checked.invoice.orders[0].externalOrderId === '1001' &&
      checked.invoice.items[0].sku === 'SKU-1001',
    'the check returns what the person has to confirm',
  );
  reset();
  let r = await request(first);
  ok(
    r.outcome === 'AUTHORIZED' &&
      posts().length === 1 &&
      posts()[0].body === '{"orders":[1001]}',
    'one request with the order number',
  );
  ok(
    requests.findIndex((x) => x.path.endsWith('/invoices/orders/1001')) <
      requests.findIndex((x) => x.method === 'POST'),
    'the existing invoice is queried right before, even after a recent check',
  );
  let s = await fiscalStatus(first);
  ok(
    s.o === 'AUTHORIZED' && s.f === 'AUTHORIZED' && xmlJobs.length === 1,
    'the order is updated and the XML is scheduled',
  );
  let st = await service.status(companyA, first);
  ok(
    st.enabled &&
      st.attempt.status === 'AUTHORIZED' &&
      st.attempt.requestedBy === 'Pessoa Teste' &&
      st.attempt.finishedAt,
    'who requested it is recorded',
  );
  ok(
    (await actions(first)).slice(-2).join() ===
      'ISSUE_REQUESTED,ISSUE_ANSWERED',
    'request and answer are in the history',
  );
  reset();
  r = await request(first);
  ok(
    r.outcome === 'NOT_READY' && !posts().length,
    'an order with an invoice is never requested again',
  );

  // Confirmation must match.
  const changed = await order('1002');
  reset();
  await assert.rejects(request(changed, [changed], '10.00'), /mudou/);
  await assert.rejects(request(changed, [changed, first]), /mudou/);
  ok(!posts().length, 'a confirmation that does not match sends nothing');

  // Not released / issued by hand meanwhile.
  held.add('S1002');
  ok(
    (await request(changed)).outcome === 'NOT_READY' && !posts().length,
    'a shipment not released sends nothing',
  );
  held.clear();
  await checksService.check(companyA, changed, user);
  invoices.set('1002', invoice('authorized'));
  ok(
    (await request(changed)).outcome === 'NOT_READY' && !posts().length,
    'an invoice issued by hand seconds ago is seen and sends nothing',
  );

  // Cart.
  carts.set('C1', ['2001', '2002']);
  const a = await order('2001', { shipment: 'C1' });
  const b = await order('2002', { shipment: 'C1', total: '10.10' });
  reset();
  r = await request(a, [b, a], '36.88');
  ok(
    r.outcome === 'AUTHORIZED' &&
      posts().length === 1 &&
      JSON.parse(posts()[0].body).orders.sort().join() === '2001,2002',
    'a cart is one request with every order',
  );
  const [docs] = await db.query(
    'SELECT count(DISTINCT fiscal_document_id)::int AS docs, count(*)::int AS links FROM fiscal_document_orders WHERE order_id = ANY($1::uuid[])',
    [[a, b]],
  );
  ok(
    docs.docs === 1 &&
      docs.links === 2 &&
      (await fiscalStatus(b)).f === 'AUTHORIZED',
    'one invoice is linked to both orders',
  );
  carts.set('C2', ['2003', '2004']);
  const c = await order('2003', { shipment: 'C2' });
  await order('2004', { shipment: 'C2' });
  invoices.set('2004', invoice('authorized'));
  reset();
  r = await request(c, [c], '53.56');
  ok(
    r.outcome === 'NOT_READY' && !posts().length,
    'an invoice on another order of the cart stops the request',
  );

  // Refused: nothing was created, may be tried again after the fix.
  const refused = await order('3001');
  for (const status of [400, 200]) {
    answer = (_o, res) =>
      json(res, status, { message: 'CPF invalido', error_code: '14' });
    reset();
    r = await request(refused);
    ok(
      r.outcome === 'REFUSED' &&
        r.attempt.errorCode === '14' &&
        r.attempt.errorMessage === 'CPF do destinatário inválido' &&
        posts().length === 1,
      `refusal (HTTP ${status}) shows the marketplace's reason`,
    );
  }
  answer = (_o, res) => json(res, 403, { message: 'forbidden' });
  r = await request(refused);
  ok(
    r.outcome === 'REFUSED' && /não tem permissão/.test(r.attempt.errorMessage),
    'missing write permission is explained',
  );
  answer = issue('authorized');
  ok(
    (await request(refused)).outcome === 'AUTHORIZED',
    'a refused order can be requested again',
  );

  // No reliable answer: never repeated, the order stays locked.
  let n = 4000;
  for (const [name, reply] of [
    ['dropped connection', (_o, res) => res.destroy()],
    ['HTTP 500', (_o, res) => json(res, 500, { message: 'erro' })],
    ['HTTP 503', (_o, res) => json(res, 503, {})],
    ['HTTP 409', (_o, res) => json(res, 409, { message: 'conflict' })],
    ['unreadable success', (_o, res) => res.end('<html>')],
    ['success without an invoice', (_o, res) => json(res, 200, {})],
  ]) {
    const id = await order(String(++n));
    answer = reply;
    reset();
    r = await request(id);
    ok(
      r.outcome === 'UNCERTAIN' && posts().length === 1 && lookups.length === 1,
      `${name}: uncertain, sent once, only looked up afterwards`,
    );
    answer = issue('authorized');
    r = await request(id);
    ok(
      r.outcome === 'NOT_READY' &&
        posts().length === 1 &&
        /já pediu esta nota/.test(
          r.view.checks.find((x) => x.code === 'INVOICE').message,
        ),
      `${name}: a new request is blocked`,
    );
    if (name !== 'dropped connection') continue;
    invoices.set(String(n), invoice('authorized'));
    await documents.syncOrder(companyA, id, {
      source: FiscalSyncSource.RECONCILIATION,
    });
    st = await service.status(companyA, id);
    ok(
      st.attempt.status === 'AUTHORIZED' &&
        (await fiscalStatus(id)).f === 'AUTHORIZED',
      'an invoice found later settles the uncertain request',
    );
  }
  const lost = await order('4100');
  answer = (o, res) => issue('authorized')(o, res, { silent: true });
  reset();
  r = await request(lost);
  ok(
    r.outcome === 'AUTHORIZED' && posts().length === 1,
    'answer lost but invoice created: found by the lookup',
  );

  // Processing and rejected.
  const slow = await order('5001');
  answer = issue('processing');
  reset();
  r = await request(slow);
  ok(
    r.outcome === 'PROCESSING' &&
      (await fiscalStatus(slow)).f === 'PROCESSING' &&
      lookups.length === 1,
    'processing invoice is followed by lookups',
  );
  Object.assign(invoices.get('5001'), { status: 'authorized' });
  await documents.syncOrder(companyA, slow, {
    source: FiscalSyncSource.RECONCILIATION,
  });
  ok(
    (await service.status(companyA, slow)).attempt.status === 'AUTHORIZED',
    'and settled when authorized',
  );
  const rejected = await order('5002');
  answer = issue('rejected', {
    errors: [{ code: '778', description: 'NCM inexistente' }],
  });
  r = await request(rejected);
  ok(
    r.outcome === 'REJECTED' &&
      r.attempt.errorMessage === 'NCM inexistente' &&
      (await fiscalStatus(rejected)).f === 'REJECTED',
    'rejection by the tax authority shows the reason',
  );
  reset();
  ok(
    (await request(rejected)).outcome === 'NOT_READY' && !posts().length,
    'a rejected invoice is not issued again by Omni',
  );

  // Concurrency.
  answer = (o, res) => setTimeout(() => issue('authorized')(o, res), 150);
  const twice = await order('6001');
  reset();
  let all = await Promise.allSettled([1, 2, 3, 4].map(() => request(twice)));
  ok(
    posts().length === 1 &&
      all.filter((x) => x.value?.outcome === 'AUTHORIZED').length === 1,
    'simultaneous clicks send a single request',
  );
  carts.set('C3', ['6002', '6003']);
  const x = await order('6002', { shipment: 'C3' });
  const y = await order('6003', { shipment: 'C3' });
  reset();
  all = await Promise.allSettled(
    [x, y].map((id) => request(id, [x, y], '53.56')),
  );
  ok(
    posts().length === 1,
    'two orders of the same cart at once send a single request',
  );
  await assert.rejects(
    db.query(
      `INSERT INTO fiscal_issuance_attempt_orders(company_id,attempt_id,order_id)
       SELECT company_id,id,$1 FROM fiscal_issuance_attempts WHERE status='REFUSED' LIMIT 1`,
      [twice],
    ),
    /uq_fiscal_issuance_active_order/,
  );
  ok(true, 'the database itself refuses a second open request');

  // Interrupted between registering and answering.
  const stuck = await order('7001');
  const [attempt] = await db.query(
    `INSERT INTO fiscal_issuance_attempts(company_id,sales_channel_connection_id,provider,total_amount,requested_by,correlation_id,requested_at)
     VALUES($1,$2,'X',1,$3,gen_random_uuid(),now()-interval '10 minutes') RETURNING id`,
    [companyA, conn.id, user],
  );
  await db.query(
    'INSERT INTO fiscal_issuance_attempt_orders(company_id,attempt_id,order_id) VALUES($1,$2,$3)',
    [companyA, attempt.id, stuck],
  );
  reset();
  ok(
    (await service.status(companyA, stuck)).attempt.status === 'UNCERTAIN' &&
      (await request(stuck)).outcome === 'NOT_READY' &&
      !posts().length,
    'an interrupted request is uncertain and keeps the order locked',
  );

  // HTTP: permission and body.
  const { Test } = require('@nestjs/testing');
  const { ValidationPipe } = require('@nestjs/common');
  const { CompanyGuard } = require('../../src/companies/guards/company.guard');
  const { CompaniesService } = require('../../src/companies/companies.service');
  const { JwtAuthGuard } = require('../../src/auth/guards/jwt-auth.guard');
  const {
    FiscalDocumentsController,
  } = require('../../src/fiscal/fiscal-documents.controller');
  const {
    FiscalPermissionsGuard,
  } = require('../../src/fiscal/fiscal-permissions');
  const { FiscalXmlService } = require('../../src/fiscal/fiscal-xml.service');
  let role = 'MANAGER';
  const mod = await Test.createTestingModule({
    controllers: [FiscalDocumentsController],
    providers: [
      { provide: DataSource, useValue: db },
      { provide: FiscalDocumentsService, useValue: documents },
      { provide: FiscalIssuanceService, useValue: checksService },
      { provide: FiscalIssuanceRequestService, useValue: service },
      { provide: FiscalXmlService, useValue: {} },
      FiscalPermissionsGuard,
      CompanyGuard,
      {
        provide: CompaniesService,
        useValue: {
          activeMembership: async (companyId, userId) => ({
            companyId,
            userId,
            role,
          }),
        },
      },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({
      canActivate: (ctx) => {
        ctx.switchToHttp().getRequest().user = { id: user };
        return true;
      },
    })
    .compile();
  httpApp = mod.createNestApplication({ logger: false });
  httpApp.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await httpApp.listen(0, '127.0.0.1');
  const call = async (id, payload) => {
    const res = await fetch(
      `http://127.0.0.1:${httpApp.getHttpServer().address().port}/fiscal/orders/${id}/${payload ? 'issue' : ''}`,
      {
        method: payload ? 'POST' : 'GET',
        headers: {
          'content-type': 'application/json',
          'X-Company-Id': companyA,
        },
        body: payload && JSON.stringify(payload),
      },
    );
    return { status: res.status, body: await res.json() };
  };
  const web = await order('8001');
  const payload = { orderIds: [web], totalAmount: '26.78' };
  answer = issue('authorized');
  reset();
  ok(
    (await call(web, payload)).status === 403 && !requests.length,
    'a manager cannot issue by default',
  );
  role = 'ADMIN';
  ok(
    (await call(web, { ...payload, totalAmount: '1' })).status === 400 &&
      (await call(web, { orderIds: [] })).status === 400 &&
      !requests.length,
    'an incomplete confirmation is refused',
  );
  const issued = await call(web, payload);
  ok(
    issued.status === 200 &&
      issued.body.outcome === 'AUTHORIZED' &&
      posts().length === 1,
    'an administrator issues',
  );
  const seen = await call(web);
  ok(
    seen.body.issuance.enabled &&
      seen.body.issuance.attempt.status === 'AUTHORIZED' &&
      seen.body.capabilities.REQUEST_ISSUANCE.implemented,
    'the order shows the request',
  );
  await channels.updateIssuance(companyA, user, conn.id, {
    enabled: false,
    expectedVersion: 1,
    reason: 'fim',
  });
  const off = await order('8002');
  reset();
  ok(
    (await call(off, { ...payload, orderIds: [off] })).status === 409 &&
      !requests.length,
    'turning the account off stops new requests',
  );

  console.log('ALL FISCAL ISSUE CHECKS PASSED:', checks);
})()
  .catch((e) => {
    console.error(e.message);
    console.error(e.stack?.split('\n').slice(1, 6).join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (httpApp) await httpApp.close();
    server?.closeAllConnections();
    server?.close();
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });
