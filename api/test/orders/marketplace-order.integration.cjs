require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { ConfigService } = require('@nestjs/config');
const root = path.resolve(__dirname, '../..');
const load = (file) => require(path.join(root, 'dist', file));

(async () => {
  const url = process.env.ORDER_TEST_DATABASE_URL;
  if (!url) throw Error('ORDER_TEST_DATABASE_URL must point to a disposable local PostgreSQL database');
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  const name = `order_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url); target.pathname = `/${name}`;
  const db = new DataSource({ type: 'postgres', url: target.toString(), entities: [root + '/dist/**/*.entity.js'], migrations: [root + '/dist/database/migrations/*.js'], synchronize: false });
  await db.initialize();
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
    const company = (await create('companies', { legal_name: 'Order Test', trade_name: 'Order Test', document: '33333333333333' })).id;
    const user = (await create('users', { name: 'Test', email: 'orders@example.test', password_hash: 'test' })).id;
    await create('company_members', { company_id: company, user_id: user, role: 'ADMIN', is_active: true });
    const channel = await create('sales_channels', { code: 'MERCADO_LIVRE', name: 'Mercado Livre' });
    const connectionRow = await create('sales_channel_connections', { company_id: company, sales_channel_id: channel.id, display_name: 'test', external_account_id: '604560266', status: 'CONNECTED', created_by_user_id: user });
    const product = await create('products', { company_id: company, sku: '0110', name: 'Produto teste', unit_of_measure: 'UN', sale_price: '10', status: 'ACTIVE' });
    await db.query('INSERT INTO inventory_balances(company_id,product_id,current_quantity,reserved_quantity) VALUES($1,$2,4,0)', [company, product.id]);
    const listing = await create('marketplace_listings', { company_id: company, connection_id: connectionRow.id, sales_channel_id: channel.id, external_item_id: 'MLB5199879537', external_seller_id: '604560266', title: 'Produto teste', status: 'active', currency: 'BRL' });
    await create('product_marketplace_links', { company_id: company, product_id: product.id, marketplace_listing_id: listing.id, status: 'ACTIVE', link_source: 'MANUAL', linked_by_user_id: user, linked_at: new Date() });
    const { MercadoLivreConnector } = load('marketplace-connectors/mercado-livre/mercado-livre.connector');
    const { OrderImportService } = load('orders/order-import.service');
    const { MercadoLivreOrderStatusMapper } = load('orders/mappers/mercado-livre-order-status.mapper');
    const { OrderProcessingService } = load('orders/order-processing.service');
    const { BundlesCompositionService } = load('product_bundles/bundles-composition/bundles-composition.service');
    const { InventoryService } = load('inventory/inventory.service');
    const { InventoryBalance } = load('inventory/entities/inventory-balance.entity');
    const { InventoryMovement } = load('inventory/entities/inventory-movement.entity');
    const { InventoryReservation } = load('inventory/entities/inventory-reservation.entity');
    const { Order, OrderItem } = load('orders/entities/order.entity');
    const context = { companyId: company, connectionId: connectionRow.id, channelCode: 'MERCADO_LIVRE', externalAccountId: '604560266', correlationId: randomUUID(), operationId: 'test', locale: 'pt-BR', credentials: { accessToken: 'fake' }, metadata: {} };
    const response = (id = 2000019767352622, payment = 'approved') => ({ id, pack_id: 2000016251055945, status: 'paid', date_created: '2026-11-25T08:08:06.000-04:00', last_updated: '2026-11-25T08:09:41.000-04:00', total_amount: 40, currency_id: 'BRL', seller: { id: 604560266 }, payments: [{ status: payment }], order_items: [{ item: { id: 'MLB5199879537', title: 'Produto teste', seller_sku: '0110' }, quantity: 4, unit_price: 10, currency_id: 'BRL' }] });
    const connector = new MercadoLivreConnector(new ConfigService({ MERCADO_LIVRE_CONNECTOR_ENABLED: true }), { getOrder: async () => response() });
    const external = await connector.getOrder({ context, externalOrderId: '2000019767352622' });
    assert.ok(Number.isFinite(external.updatedAt.getTime()));
    const importer = new OrderImportService(db, new MercadoLivreOrderStatusMapper());
    const connection = await db.getRepository(load('sales-channels/entities/sales-channel-connection.entity').SalesChannelConnection).findOneByOrFail({ id: connectionRow.id });
    for (let attempt = 0; attempt < 5; attempt++) {
      await assert.rejects(
        importer.ingestMarketplace(connection, { ...external, updatedAt: new Date('invalid') }),
        /external_updated_at/,
      );
    }
    assert.equal((await db.query('SELECT count(*)::int n FROM marketplace_order_imports WHERE company_id=$1', [company]))[0].n, 0);
    const bundles = new BundlesCompositionService(db);
    const inventory = new InventoryService(db, db.getRepository(InventoryBalance), db.getRepository(InventoryMovement), db.getRepository(InventoryReservation), bundles);
    const processor = new OrderProcessingService(db.getRepository(Order), inventory, bundles, db);
    const [first, second] = await Promise.all([importer.ingestMarketplace(connection, external), importer.ingestMarketplace(connection, external)]);
    assert.equal(first.id, second.id);
    await Promise.all([processor.process(company, first.id), processor.process(company, first.id)]);
    for (let i = 0; i < 5; i++) { const again = await importer.ingestMarketplace(connection, external); await processor.process(company, again.id); }
    const orderRows = await db.query('SELECT id,external_order_id,marketplace_pack_id,payment_status FROM orders WHERE company_id=$1', [company]);
    assert.equal(orderRows.length, 1);
    assert.equal(orderRows[0].marketplace_pack_id, '2000016251055945');
    assert.equal(orderRows[0].payment_status, 'PAID');
    const items = await db.getRepository(OrderItem).findBy({ orderId: first.id });
    assert.equal(items.length, 1); assert.equal(Number(items[0].quantity), 4);
    const balance = await db.getRepository(InventoryBalance).findOneByOrFail({ companyId: company, productId: product.id });
    assert.equal(Number(balance.currentQuantity), 0);
    assert.equal(Number(balance.reservedQuantity), 0);
    assert.equal(await db.getRepository(InventoryReservation).countBy({ companyId: company, productId: product.id }), 0);
    assert.equal(await db.getRepository(InventoryMovement).countBy({ companyId: company, productId: product.id, type: 'SALE_COMPLETED' }), 1);
    const secondExternal = { ...external, externalId: '2000019767483680', externalNumber: '2000019767483680', status: 'created', paymentStatus: 'pending' };
    await importer.ingestMarketplace(connection, secondExternal);
    const shared = await db.query('SELECT external_order_id FROM orders WHERE company_id=$1 AND marketplace_pack_id=$2 ORDER BY external_order_id', [company, '2000016251055945']);
    assert.deepEqual(shared.map(x => x.external_order_id), ['2000019767352622', '2000019767483680']);
    const { OrdersService } = load('orders/orders.service');
    const orderService = new OrdersService(db.getRepository(Order));
    const search = async value => orderService.list(company, { search: value, page: 1, limit: 20, sortBy: 'purchasedAt', sortDirection: 'DESC' });
    assert.equal((await search('2000019767352622')).meta.total, 1);
    assert.equal((await search('2000016251055945')).meta.total, 2);
    const old = await create('orders', { company_id: company, internal_number: '999', source: 'MANUAL', status: 'NEW', processing_status: 'RECEIVED', payment_status: 'PENDING', shipping_status: 'PENDING', fiscal_status: 'NOT_ISSUED', currency: 'BRL', commission_status: 'NOT_AVAILABLE' });
    assert.equal(old.marketplace_pack_id, null);
    const found = await db.query('SELECT count(*)::int n FROM orders WHERE company_id=$1 AND marketplace_pack_id=$2', [company, '2000016251055945']);
    assert.equal(found[0].n, 2);
    await db.undoLastMigration();
    await db.runMigrations();
    assert.equal((await db.query('SELECT marketplace_pack_id FROM orders WHERE id=$1', [old.id]))[0].marketplace_pack_id, null);
    console.log('PASS: normalized GET date, five rejected attempts then recovery, concurrent and repeated import, single direct sale, shared pack, searches, legacy row, migration down/up');
  } finally {
    await db.destroy();
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.destroy();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
