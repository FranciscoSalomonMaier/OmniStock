// Regression: re-importing an order must not erase fiscal data already recorded.
// Uses only fictitious data in a throwaway database; no marketplace or SEFAZ calls.
require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const root = path.resolve(__dirname, '../..');
const load = (file) => require(path.join(root, 'dist', file));

(async () => {
  const url = process.env.ORDER_TEST_DATABASE_URL;
  if (!url) throw Error('ORDER_TEST_DATABASE_URL must point to a disposable local PostgreSQL database');
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  const name = `order_fiscal_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url); target.pathname = `/${name}`;
  const db = new DataSource({ type: 'postgres', url: target.toString(), entities: [root + '/dist/**/*.entity.js'], migrations: [root + '/dist/database/migrations/*.js'], synchronize: false });
  await db.initialize();
  const failures = [];
  const check = async (label, fn) => {
    try { await fn(); console.log(`ok   ${label}`); }
    catch (error) { failures.push(label); console.log(`FAIL ${label}\n     ${error.message.split('\n').join('\n     ')}`); }
  };
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.runMigrations();
    const create = async (table, overrides) => {
      const columns = await db.query(`SELECT column_name,data_type,udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_nullable='NO' AND column_default IS NULL`, [table]);
      const values = { ...overrides };
      for (const c of columns) {
        if (c.column_name in values) continue;
        if (c.data_type === 'USER-DEFINED') {
          const entry = await db.query('SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_type.oid=enumtypid WHERE typname=$1 ORDER BY enumsortorder LIMIT 1', [c.udt_name]);
          values[c.column_name] = entry[0].enumlabel;
        } else values[c.column_name] = c.data_type.includes('timestamp') ? new Date() : c.data_type === 'boolean' ? false : c.data_type === 'uuid' ? randomUUID() : ['numeric', 'integer', 'bigint'].includes(c.data_type) ? '0' : 'test';
      }
      const names = Object.keys(values);
      return (await db.query(`INSERT INTO "${table}"(${names.map(n => '"' + n + '"').join(',')}) VALUES(${names.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`, names.map(n => values[n])))[0];
    };
    const user = (await create('users', { name: 'Test', email: 'fiscal@example.test', password_hash: 'test' })).id;
    const channel = await create('sales_channels', { code: 'MERCADO_LIVRE', name: 'Mercado Livre' });
    const company = async (label, document) => {
      const id = (await create('companies', { legal_name: label, trade_name: label, document })).id;
      await create('company_members', { company_id: id, user_id: user, role: 'ADMIN', is_active: true });
      return id;
    };
    const companyA = await company('Fiscal A', '11111111000111');
    const companyB = await company('Fiscal B', '22222222000122');
    const { SalesChannelConnection } = load('sales-channels/entities/sales-channel-connection.entity');
    const connect = async (companyId, account) => {
      const row = await create('sales_channel_connections', { company_id: companyId, sales_channel_id: channel.id, display_name: account, external_account_id: account, status: 'CONNECTED', created_by_user_id: user });
      return db.getRepository(SalesChannelConnection).findOneOrFail({ where: { id: row.id }, relations: { channel: true } });
    };
    const connA1 = await connect(companyA, '900000001');
    const connA2 = await connect(companyA, '900000002');
    const connB1 = await connect(companyB, '900000003');
    const { OrderImportService } = load('orders/order-import.service');
    const { MercadoLivreOrderStatusMapper } = load('orders/mappers/mercado-livre-order-status.mapper');
    const importer = new OrderImportService(db, new MercadoLivreOrderStatusMapper());

    // Fictitious normalized order (same shape the connector produces).
    const external = (externalId, updatedAt, overrides = {}) => ({
      externalId, externalNumber: externalId, status: 'paid', paymentStatus: 'approved', shippingStatus: 'pending',
      purchasedAt: new Date('2026-12-01T10:00:00Z'), updatedAt: new Date(updatedAt),
      buyer: { name: 'Comprador Ficticio', document: null, email: null, phone: null },
      shippingAddress: { street: '', number: null, complement: null, district: null, city: '', state: '', postalCode: '', country: 'BR' },
      items: [{ externalItemId: 'MLB0000000001', variationId: null, externalSku: 'SKU-FICT', title: 'Item ficticio', quantity: 1, unitPrice: 10, totalPrice: 10 }],
      subtotal: 10, shippingAmount: 0, discountAmount: 0, totalAmount: 10, currency: 'BRL', metadata: {},
      ...overrides,
    });
    const fiscalRow = async (orderId) => (await db.query('SELECT * FROM order_fiscal_data WHERE order_id=$1', [orderId]))[0];
    const orderRow = async (orderId) => (await db.query('SELECT * FROM orders WHERE id=$1', [orderId]))[0];
    const invoice = { fiscal_status: 'AUTHORIZED', invoice_id: randomUUID(), invoice_access_key: '0'.repeat(44), invoice_number: '123', invoice_series: '1', issued_at: new Date('2026-12-02T12:00:00Z') };
    // Simulates a fiscal flow that already registered an authorized invoice (no external call).
    const registerInvoice = async (orderId, extra = {}) => {
      await db.query(
        `UPDATE order_fiscal_data SET fiscal_status=$2, invoice_id=$3, invoice_access_key=$4, invoice_number=$5, invoice_series=$6, issued_at=$7,
           customer_document=$8, customer_state_registration=$9, fiscal_email=$10, operation_nature=$11, default_cfop=$12 WHERE order_id=$1`,
        [orderId, invoice.fiscal_status, invoice.invoice_id, invoice.invoice_access_key, invoice.invoice_number, invoice.invoice_series, invoice.issued_at,
          extra.customer_document ?? '00000000000', 'ISENTO', 'fiscal@example.test', 'Venda de mercadoria', '5102'],
      );
      await db.query(`UPDATE orders SET fiscal_status='AUTHORIZED' WHERE id=$1`, [orderId]);
    };
    const assertInvoiceKept = async (orderId) => {
      const f = await fiscalRow(orderId);
      const pick = ({ fiscal_status, invoice_id, invoice_access_key, invoice_number, invoice_series, issued_at, customer_document, customer_state_registration, fiscal_email, operation_nature, default_cfop }) =>
        ({ fiscal_status, invoice_id, invoice_access_key, invoice_number, invoice_series, issued_at: issued_at?.toISOString() ?? null, customer_document, customer_state_registration, fiscal_email, operation_nature, default_cfop });
      assert.deepEqual(
        { orders_fiscal_status: (await orderRow(orderId)).fiscal_status, ...pick(f) },
        { orders_fiscal_status: 'AUTHORIZED', ...pick({ ...invoice, customer_document: '00000000000', customer_state_registration: 'ISENTO', fiscal_email: 'fiscal@example.test', operation_nature: 'Venda de mercadoria', default_cfop: '5102' }) },
      );
    };

    await check('D. new order starts without an invoice', async () => {
      const order = await importer.ingestMarketplace(connA1, external('3000000000000001', '2026-12-01T10:05:00Z'));
      const f = await fiscalRow(order.id);
      assert.equal((await orderRow(order.id)).fiscal_status, 'NOT_ISSUED');
      assert.equal(f.company_id, companyA);
      assert.equal(f.fiscal_status, 'NOT_ISSUED');
      for (const field of ['invoice_id', 'invoice_access_key', 'invoice_number', 'invoice_series', 'issued_at', 'customer_document', 'customer_state_registration', 'fiscal_email', 'operation_nature', 'default_cfop'])
        assert.equal(f[field], null, field);
      assert.equal(f.fiscal_name, 'Comprador Ficticio');
    });

    const orderA = await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-01T10:05:00Z'));
    await registerInvoice(orderA.id);

    await check('A. newer external update keeps invoice data and still updates the order', async () => {
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-03T09:00:00Z', { status: 'paid', shippingStatus: 'delivered', totalAmount: 12, subtotal: 12, buyer: { name: 'Comprador Renomeado', document: '111.111.111-11', email: 'outro@example.test', phone: null } }));
      const o = await orderRow(orderA.id);
      assert.equal(o.external_updated_at.toISOString(), '2026-12-03T09:00:00.000Z', 'external_updated_at updated');
      assert.equal(o.external_shipping_status, 'delivered', 'external_shipping_status updated');
      assert.equal(o.total_amount, '12.00', 'total_amount updated');
      await assertInvoiceKept(orderA.id);
      assert.equal((await fiscalRow(orderA.id)).fiscal_name, 'Comprador Ficticio', 'buyer data frozen after invoice');
    });

    await check('B. manual reprocessing keeps invoice data', async () => {
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-03T09:00:00Z'), true);
      await assertInvoiceKept(orderA.id);
    });

    await check('C. same or older timestamp writes nothing', async () => {
      const before = { order: await orderRow(orderA.id), fiscal: await fiscalRow(orderA.id) };
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-03T09:00:00Z', { totalAmount: 99, subtotal: 99 }));
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-02T09:00:00Z', { totalAmount: 98, subtotal: 98 }));
      assert.deepEqual(await orderRow(orderA.id), before.order);
      assert.deepEqual(await fiscalRow(orderA.id), before.fiscal);
    });

    await check('E. buyer fiscal data missing in the payload is not erased', async () => {
      const order = await importer.ingestMarketplace(connA1, external('3000000000000003', '2026-12-01T10:05:00Z'));
      await db.query(`UPDATE order_fiscal_data SET customer_document='00000000000', fiscal_email='fiscal@example.test' WHERE order_id=$1`, [order.id]);
      await importer.ingestMarketplace(connA1, external('3000000000000003', '2026-12-04T10:00:00Z', { buyer: { name: '', document: null, email: null, phone: null } }));
      const f = await fiscalRow(order.id);
      assert.equal(f.customer_document, '00000000000', 'customer_document');
      assert.equal(f.fiscal_email, 'fiscal@example.test', 'fiscal_email');
      assert.equal(f.fiscal_name, 'Comprador Ficticio', 'fiscal_name');
      assert.equal(f.fiscal_status, 'NOT_ISSUED');
    });

    await check('E. valid buyer data still refreshes before any invoice exists', async () => {
      const order = await importer.ingestMarketplace(connA1, external('3000000000000004', '2026-12-01T10:05:00Z'));
      await importer.ingestMarketplace(connA1, external('3000000000000004', '2026-12-04T10:00:00Z', { buyer: { name: 'Nome Novo', document: '000.000.000-00', email: 'novo@example.test', phone: null } }));
      const f = await fiscalRow(order.id);
      assert.equal(f.fiscal_name, 'Nome Novo');
      assert.equal(f.customer_document, '00000000000');
      assert.equal(f.fiscal_email, 'novo@example.test');
    });

    await check('F. same external id on another connection or company gets its own clean fiscal row', async () => {
      const otherConnection = await importer.ingestMarketplace(connA2, external('3000000000000002', '2026-12-05T10:00:00Z'));
      const otherCompany = await importer.ingestMarketplace(connB1, external('3000000000000002', '2026-12-05T10:00:00Z'));
      assert.notEqual(otherConnection.id, orderA.id);
      assert.notEqual(otherCompany.id, orderA.id);
      for (const [order, companyId] of [[otherConnection, companyA], [otherCompany, companyB]]) {
        const f = await fiscalRow(order.id);
        assert.equal(f.company_id, companyId, 'fiscal row belongs to the order company');
        assert.equal(f.fiscal_status, 'NOT_ISSUED');
        assert.equal(f.invoice_id, null);
        assert.equal(f.invoice_access_key, null);
        assert.equal((await orderRow(order.id)).fiscal_status, 'NOT_ISSUED');
      }
      await assertInvoiceKept(orderA.id);
      assert.equal((await db.query('SELECT count(*)::int n FROM order_fiscal_data f JOIN orders o ON o.id=f.order_id WHERE f.company_id<>o.company_id'))[0].n, 0);
    });

    // Item snapshots carry what the invoice was issued with; the fictitious order has no linked
    // product, so a re-import that rebuilt them from the registry would null NCM/CEST/origin.
    const itemSnapshots = `SELECT sku_snapshot,name_snapshot,description_snapshot,unit_of_measure_snapshot,ncm_snapshot,cest_snapshot,cfop_snapshot,merchandise_origin_snapshot,tax_unit_snapshot FROM order_items WHERE order_id=$1 ORDER BY external_item_id`;
    const invoicedSnapshot = { sku_snapshot: 'SKU-NOTA', name_snapshot: 'Nome na nota', description_snapshot: 'Descricao na nota', unit_of_measure_snapshot: 'CX', ncm_snapshot: '12345678', cest_snapshot: '1234567', cfop_snapshot: '5102', merchandise_origin_snapshot: '0', tax_unit_snapshot: 'CX' };
    const setSnapshot = (orderId) => db.query(
      `UPDATE order_items SET sku_snapshot=$2,name_snapshot=$3,description_snapshot=$4,unit_of_measure_snapshot=$5,ncm_snapshot=$6,cest_snapshot=$7,cfop_snapshot=$8,merchandise_origin_snapshot=$9,tax_unit_snapshot=$10 WHERE order_id=$1`,
      [orderId, ...Object.values(invoicedSnapshot)],
    );

    await check('G. item fiscal snapshots survive re-import and reprocessing after an invoice', async () => {
      await setSnapshot(orderA.id);
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-06T09:00:00Z', { items: [{ externalItemId: 'MLB0000000001', variationId: null, externalSku: 'SKU-NOVO', title: 'Titulo novo', quantity: 2, unitPrice: 6, totalPrice: 12 }], subtotal: 12, totalAmount: 12 }));
      let items = await db.query(itemSnapshots, [orderA.id]);
      assert.equal(items.length, 1);
      assert.deepEqual(items[0], invoicedSnapshot);
      assert.equal((await db.query('SELECT quantity FROM order_items WHERE order_id=$1', [orderA.id]))[0].quantity.startsWith('2'), true, 'commercial quantity still updated');
      await importer.ingestMarketplace(connA1, external('3000000000000002', '2026-12-06T09:00:00Z'), true);
      items = await db.query(itemSnapshots, [orderA.id]);
      assert.deepEqual(items[0], invoicedSnapshot);
      await assertInvoiceKept(orderA.id);
    });

    await check('G. item snapshots still refresh while no invoice exists', async () => {
      const order = await importer.ingestMarketplace(connA1, external('3000000000000005', '2026-12-01T10:05:00Z'));
      await setSnapshot(order.id);
      await importer.ingestMarketplace(connA1, external('3000000000000005', '2026-12-06T10:00:00Z'));
      const [item] = await db.query(itemSnapshots, [order.id]);
      assert.equal(item.sku_snapshot, 'SKU-FICT');
      assert.equal(item.name_snapshot, 'Item ficticio');
      assert.equal(item.ncm_snapshot, null);
      assert.equal(item.cfop_snapshot, '5102', 'CFOP is always preserved');
    });

    await check('no stock reservations or movements were created', async () => {
      assert.equal((await db.query('SELECT count(*)::int n FROM inventory_movements'))[0].n, 0);
      assert.equal((await db.query('SELECT count(*)::int n FROM inventory_reservations'))[0].n, 0);
    });
  } finally {
    await db.destroy();
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.destroy();
  }
  if (failures.length) throw Error(`${failures.length} scenario(s) failed: ${failures.join('; ')}`);
  console.log('PASS: fiscal data survives re-import (A-G)');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
