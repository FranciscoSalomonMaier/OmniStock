require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const root = path.resolve(__dirname, '../..');
const load = (file) => require(path.join(root, 'dist', file));

// Shipment type: filled on import, kept on re-import, filled once for old
// orders without re-importing them, and counted per type.
(async () => {
  const url = process.env.ORDER_TEST_DATABASE_URL;
  if (!url) throw Error('ORDER_TEST_DATABASE_URL must point to a disposable local PostgreSQL database');
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw Error('Only local test database hosts are allowed');
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  const name = `shipment_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url); target.pathname = `/${name}`;
  const db = new DataSource({ type: 'postgres', url: target.toString(), entities: [root + '/dist/**/*.entity.js'], migrations: [root + '/dist/database/migrations/*.js'], synchronize: false });
  try {
    await db.initialize();
    await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.runMigrations();
    const [{ id: company }] = await db.query(`INSERT INTO companies(legal_name,trade_name,document) VALUES('T','T','44444444444444') RETURNING id`);
    const [{ id: user }] = await db.query(`INSERT INTO users(name,email,password_hash) VALUES('T','shipment@example.test','x') RETURNING id`);
    const [existing] = await db.query(`SELECT id FROM sales_channels WHERE code='MERCADO_LIVRE'`);
    const channel = existing ?? (await db.query(`INSERT INTO sales_channels(code,name,type) VALUES('MERCADO_LIVRE','Mercado Livre','MARKETPLACE') RETURNING id`))[0];
    const [{ id: account }] = await db.query(`INSERT INTO sales_channel_connections(company_id,sales_channel_id,display_name,external_account_id,status,created_by_user_id) VALUES($1,$2,'conta','456','CONNECTED',$3) RETURNING id`, [company, channel.id, user]);
    const { SalesChannelConnection } = load('sales-channels/entities/sales-channel-connection.entity');
    const { OrderImportService } = load('orders/order-import.service');
    const { MercadoLivreOrderStatusMapper } = load('orders/mappers/mercado-livre-order-status.mapper');
    const { MarketplaceOrderProcessor } = load('marketplace-connectors/orders/marketplace-order.processor');
    const { MercadoLivreShipmentTypeService } = load('marketplace-connectors/mercado-livre/mercado-livre-shipment-type.service');
    const { ordersWithoutShipmentType, paidOrdersByShipmentType, enqueueShipmentTypes } = load('marketplace-connectors/orders/shipment-type-backfill');
    const connections = db.getRepository(SalesChannelConnection);
    const connection = await connections.findOneOrFail({ where: { id: account }, relations: { channel: true } });

    let updatedAt = new Date('2026-12-20T10:00:00Z');
    const external = (id, shipmentId) => ({
      externalId: id, externalNumber: id, status: 'paid', paymentStatus: 'approved', shippingStatus: 'unknown',
      purchasedAt: new Date(), updatedAt,
      buyer: { name: 'C', document: null, email: null },
      shippingAddress: { street: '', number: null, complement: null, district: null, city: '', state: '', postalCode: '', country: 'BR' },
      items: [{ externalItemId: 'MLB1', externalProductId: 'MLB1', externalSku: null, title: 'x', quantity: 1, unitPrice: 10, totalPrice: 10, variationId: null }],
      subtotal: 10, shippingAmount: 0, discountAmount: 0, totalAmount: 10, currency: 'BRL',
      metadata: { shipmentId, marketplacePackId: null },
    });
    const shipments = {
      901: { id: 901, status: 'ready_to_ship', origin: { sender_id: 456 }, logistic: { mode: 'me2', type: 'drop_off' } },
      902: { id: 902, status: 'ready_to_ship', origin: { sender_id: 456 }, logistic: { mode: 'me2', type: 'fulfillment' } },
      903: { id: 903, status: 'pending', substatus: 'ready_to_fix', origin: { sender_id: 456 }, logistic: { mode: 'me2', type: 'drop_off' } },
      904: { id: 904, status: 'ready_to_ship', origin: { sender_id: 999 }, logistic: { mode: 'me2', type: 'drop_off' } },
    };
    let reads = 0, stock = 0, down = false;
    const api = { getShipment: async (_t, id) => { reads++; if (down) throw Error('down'); return shipments[id]; } };
    const tokens = { validTokens: async () => ({ accessToken: 'fake' }) };
    const current = {};
    const processor = new MarketplaceOrderProcessor(connections, null,
      { get: () => ({ getOrder: async ({ externalOrderId }) => external(externalOrderId, current[externalOrderId]) }) },
      tokens, new OrderImportService(db, new MercadoLivreOrderStatusMapper()), { process: async () => { stock++; } },
      new MercadoLivreShipmentTypeService(db, api, tokens), null);
    const ingest = (id, shipmentId) => { current[id] = shipmentId; return processor.ingest(connection, id, randomUUID(), 'PERIODIC_SYNC', 'op'); };
    const rows = (order) => db.query('SELECT external_shipment_id,logistic_type,shipping_mode,tracking_number FROM order_shipments WHERE order_id=$1', [order.id]);

    const a = await ingest('1', '901');
    assert.deepEqual(await rows(a), [{ external_shipment_id: '901', logistic_type: 'drop_off', shipping_mode: 'me2', tracking_number: null }]);
    await db.query(`UPDATE order_shipments SET tracking_number='TRACK' WHERE order_id=$1`, [a.id]);
    updatedAt = new Date('2026-12-21T10:00:00Z');
    await ingest('1', '901');
    assert.deepEqual(await rows(a), [{ external_shipment_id: '901', logistic_type: 'drop_off', shipping_mode: 'me2', tracking_number: 'TRACK' }], 're-import keeps the shipment');
    assert.equal(reads, 1, 'known type is not read again');
    updatedAt = new Date('2026-12-22T10:00:00Z');
    await ingest('1', '902');
    assert.deepEqual((await rows(a)).map((r) => [r.external_shipment_id, r.logistic_type]), [['902', 'fulfillment']], 'a replaced shipment is read again');

    down = true;
    const b = await ingest('2', '901');
    assert.equal((await rows(b))[0].logistic_type, null, 'a failed read does not fail the import');
    down = false;
    const c = await ingest('3', '903');
    assert.equal((await rows(c))[0].logistic_type, null, 'contingency data is not trusted');
    const d = await ingest('4', '904');
    assert.equal((await rows(d))[0].logistic_type, null, 'shipment of another account is refused');
    await ingest('5', null);

    assert.deepEqual((await ordersWithoutShipmentType(db)).map((o) => o.orderId).sort(), [b.id, c.id, d.id].sort());
    assert.equal((await ordersWithoutShipmentType(db, randomUUID())).length, 0);
    const jobs = [];
    await enqueueShipmentTypes({ add: async (n, data, opts) => jobs.push({ name: n, data, opts }) }, await ordersWithoutShipmentType(db));
    assert.deepEqual(jobs.map((j) => j.opts.delay), [0, 1000, 2000]);
    const stockBefore = stock, [{ v }] = await db.query('SELECT updated_at::text v FROM orders WHERE id=$1', [b.id]);
    const result = await processor.process(jobs.find((j) => j.data.orderId === b.id));
    assert.equal(result.outcome, 'FILLED');
    assert.equal((await rows(b))[0].logistic_type, 'drop_off');
    assert.equal(stock, stockBefore, 'the fill never touches stock');
    assert.equal((await db.query('SELECT updated_at::text v FROM orders WHERE id=$1', [b.id]))[0].v, v, 'the fill never rewrites the order');
    await assert.rejects(processor.process(jobs.find((j) => j.data.orderId === d.id)), /não corresponde/);

    const totals = Object.fromEntries((await paidOrdersByShipmentType(db)).map((r) => [r.type, [r.total, r.last30]]));
    assert.deepEqual(totals, { fulfillment: [1, 1], drop_off: [1, 1], UNKNOWN: [2, 2], NO_SHIPMENT: [1, 1] });
    console.log('PASS: shipment type on import, kept on re-import, replaced shipment, failures, contingency, other account, one-off fill without stock, counts');
  } finally {
    if (db.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.destroy();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
