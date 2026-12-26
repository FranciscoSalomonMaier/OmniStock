// Pre-issuance checks: read-only, with sanitized fixtures and a stubbed HTTP client.
// Disposable local PostgreSQL only; nothing reaches the marketplace.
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
const name = 'fiscal_issuance_test_' + randomUUID().replace(/-/g, '');
const admin = new Client({ connectionString: url });
let db;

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

  const user = (await create('users', { email: 'issuance@example.test' })).id;
  const companyA = (await create('companies', { document: '11111111111111' }))
    .id;
  const companyB = (await create('companies', { document: '22222222222222' }))
    .id;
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
      status: o.status ?? 'PAID',
      payment_status: o.payment ?? 'PAID',
      fiscal_status: o.fiscal ?? 'NOT_ISSUED',
      purchased_at: new Date(),
    });
    await create('order_fiscal_data', {
      company_id: companyA,
      order_id: row.id,
      fiscal_status: o.fiscal ?? 'NOT_ISSUED',
    });
    if (o.shipment !== null)
      await create('order_shipments', {
        company_id: companyA,
        order_id: row.id,
        external_shipment_id: o.shipment ?? 'S' + externalId,
        logistic_type: o.logistic === undefined ? 'xd_drop_off' : o.logistic,
      });
    await create('order_items', {
      company_id: companyA,
      order_id: row.id,
      external_item_id: o.item ?? 'MLB1',
      external_variation_id: o.variation ?? null,
      sku_snapshot: 'SKU-' + externalId,
      name_snapshot: 'Item ' + externalId,
      quantity: 1,
    });
    return row.id;
  };

  const {
    MarketplaceConnectorError: E,
  } = require('../../src/marketplace-connectors/core/marketplace-errors');
  const invoices = new Map(),
    shipments = new Map(),
    releases = new Map(),
    listings = new Map();
  let calls = [];
  const answer = (map, key, fallback) => {
    const a = map.has(key) ? map.get(key) : fallback;
    if (a instanceof Error) throw a;
    return a;
  };
  // Any other client method is undefined, so a write would fail the test.
  const api = {
    getOrderInvoice: async (_t, _s, id) => {
      calls.push('invoice:' + id);
      return answer(
        invoices,
        id,
        new E('RESOURCE_NOT_FOUND', 'not found', false, 404),
      );
    },
    getShipment: async (_t, id) => {
      calls.push('release:' + id);
      return answer(releases, id, {
        id: 1,
        status: 'ready_to_ship',
        substatus: 'invoice_pending',
        logistic: { type: 'xd_drop_off' },
      });
    },
    getShipmentItems: async (_t, id) => {
      calls.push('shipment:' + id);
      return answer(shipments, id, [
        { order_id: Number(id.slice(1)), sender_id: Number(SELLER) },
      ]);
    },
    getCanInvoice: async (_t, item, variation) => {
      calls.push('listing:' + item + (variation ? '/' + variation : ''));
      return answer(listings, item, { status: true });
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
  const {
    FiscalIssuanceService,
  } = require('../../src/fiscal/fiscal-issuance.service');
  const registry = new FiscalProviderRegistry(
    new MercadoLivreFiscalProvider(api),
  );
  const credentials = { accessToken: async () => 'test-token' };
  const service = new FiscalIssuanceService(
    db,
    registry,
    credentials,
    new FiscalDocumentsService(db, registry, credentials),
    { on: false },
  );
  const check = async (id) => {
    calls = [];
    const r = await service.check(companyA, id, user);
    return {
      ...r,
      of: (code) => r.checks.find((c) => c.code === code),
    };
  };

  const ready = await order('1001', { variation: '77' });
  let r = await check(ready);
  ok(
    r.situation === 'READY' && r.checks.length === 7 && r.checkedAt,
    'paid order outside Full with everything confirmed is ready',
  );
  ok(
    calls.join() ===
      'invoice:1001,release:S1001,shipment:S1001,listing:MLB1/77',
    'only the four documented reads are made, by variation',
  );
  r = await check(ready);
  ok(
    r.situation === 'READY' && !calls.includes('invoice:1001'),
    'an immediate repeat reuses the invoice lookup',
  );

  const held = (date) => ({
    id: 1,
    status: 'pending',
    substatus: 'buffered',
    logistic: { type: 'xd_drop_off' },
    lead_time: { buffering: { date } },
  });
  for (const [date, shown] of [
    ['2027-01-04T00:00:00.000-03:00', 'Previsão: 04/01/2027.'],
    ['2027-01-04T00:00:00.000Z', 'Previsão: 04/01/2027.'],
    ['2027-01-05T01:30:00.000Z', 'Previsão: 04/01/2027.'],
    [null, 'para nota.'],
  ]) {
    releases.set('S1001', held(date));
    r = await check(ready);
    ok(
      r.situation === 'WAITING' &&
        r.of('RELEASE').status === 'WAITING' &&
        r.of('RELEASE').message.endsWith(shown),
      `held shipment (${date}) waits and is not ready`,
    );
  }
  releases.set('S1001', { id: 1, status: 'shipped' });
  ok(
    (await check(ready)).situation === 'BLOCKED',
    'shipment past the invoice step is not ready',
  );
  releases.set('S1001', new E('PROVIDER_UNAVAILABLE', 'fora do ar', true, 503));
  r = await check(ready);
  ok(
    r.situation === 'TO_CHECK' && r.of('RELEASE').status === 'UNKNOWN',
    'failed shipment lookup never counts as ready',
  );
  releases.delete('S1001');

  for (const [id, options, code] of [
    ['1002', { payment: 'PENDING' }, 'PAYMENT'],
    ['1003', { status: 'CANCELED' }, 'PAYMENT'],
    ['1004', { logistic: null }, 'SHIPMENT'],
    ['1005', { shipment: null }, 'SHIPMENT'],
    ['1006', { fiscal: 'REJECTED' }, 'INVOICE'],
  ]) {
    r = await check(await order(id, options));
    ok(
      r.situation === 'BLOCKED' &&
        r.of(code).status === 'BLOCKED' &&
        !calls.length,
      `${JSON.stringify(options)} blocks without calling the marketplace`,
    );
  }
  r = await check(await order('1007', { logistic: 'fulfillment' }));
  ok(
    r.situation === 'NOT_APPLICABLE' && !calls.length,
    'Full: nothing to issue',
  );

  invoices.set('1008', {
    id: 'inv-1',
    status: 'authorized',
    transaction_status: 'authorized',
    invoice_number: 1,
    invoice_series: '1',
    attributes: { invoice_key: '3'.repeat(44) },
  });
  r = await check(await order('1008'));
  ok(
    r.situation === 'NOT_APPLICABLE' && r.order.fiscalStatus === 'AUTHORIZED',
    'an invoice found by the check is recorded and stops the order',
  );

  invoices.set('1009', new E('PROVIDER_UNAVAILABLE', 'fora do ar', true, 503));
  r = await check(await order('1009'));
  ok(
    r.situation === 'TO_CHECK' && r.of('INVOICE').status === 'UNKNOWN',
    'failed invoice lookup never counts as ready',
  );
  const denied = await order('1010', { item: 'MLB403' });
  listings.set('MLB403', new E('PERMISSION_DENIED', 'sem acesso', false, 403));
  r = await check(denied);
  ok(
    r.situation === 'TO_CHECK' &&
      r.of('LISTINGS').status === 'UNKNOWN' &&
      r.of('LISTINGS').message.includes('sem acesso'),
    'denied listing check is shown as not checked',
  );
  listings.set('MLB403', {});
  ok(
    (await check(denied)).of('LISTINGS').status === 'UNKNOWN',
    'listing answer without a status is not trusted',
  );
  listings.set('MLB403', { status: false });
  r = await check(denied);
  ok(
    r.situation === 'BLOCKED' &&
      r.of('LISTINGS').details[0].includes('SKU-1010'),
    'listing without fiscal data blocks and is named',
  );

  const line = (id, seller = SELLER) => ({
    order_id: Number(id),
    sender_id: Number(seller),
  });
  const cart = await order('2001', { shipment: 'C1' });
  shipments.set('C1', [line('2001'), line('2002'), line('9999', '5')]);
  r = await check(cart);
  ok(
    r.situation === 'BLOCKED' && r.of('CART').details.join() === 'Pedido 2002',
    'cart with an order missing in Omni blocks; other sellers are ignored',
  );
  const second = await order('2002', {
    shipment: 'C1',
    item: 'MLB2',
    payment: 'PENDING',
  });
  r = await check(cart);
  ok(r.of('CART').status === 'BLOCKED', 'unpaid order of the cart blocks');
  await db.query("UPDATE orders SET payment_status='PAID' WHERE id=$1", [
    second,
  ]);
  r = await check(cart);
  ok(
    r.situation === 'READY' &&
      r.of('CART').details.length === 2 &&
      calls.includes('listing:MLB1') &&
      calls.includes('listing:MLB2'),
    'complete cart is ready and checks the listings of every order',
  );
  shipments.set('C1', []);
  r = await check(cart);
  ok(
    r.situation === 'TO_CHECK' && r.of('CART').status === 'UNKNOWN',
    'shipment that does not list the order is not trusted',
  );

  const list = await service.list(companyA, 1, 100);
  const listed = list.data.map((d) => d.order.externalOrderId).sort();
  ok(
    listed.join() === '1001,1004,1005,1006,1009,1010,2001,2002' &&
      list.meta.total === listed.length,
    'list has only paid orders outside Full without an invoice',
  );
  ok(
    list.data.every((d) => d.situation !== 'READY'),
    'the list never says ready without asking the marketplace',
  );
  const paged = await service.list(companyA, 2, 3);
  ok(paged.data.length === 3 && paged.meta.total === 8, 'list is paginated');
  ok(
    (await service.list(companyB)).meta.total === 0,
    'another company sees no orders',
  );
  await assert.rejects(service.check(companyB, ready, user), /não encontrado/);
  ok(true, 'another company cannot check the order');

  await db.query(
    "UPDATE sales_channel_connections SET status='DISCONNECTED' WHERE id=$1",
    [conn.id],
  );
  r = await check(ready);
  ok(
    r.of('CHANNEL').status === 'BLOCKED' && !calls.length,
    'disconnected account blocks',
  );

  console.log('ALL FISCAL ISSUANCE CHECKS PASSED:', checks);
})()
  .catch((e) => {
    console.error(e.message);
    console.error(e.stack?.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });
