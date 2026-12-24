// "Validar" must query Mercado Livre instead of rereading the copy kept by Omni.
// Runs against a disposable local PostgreSQL and a fake Mercado Livre server.
require('reflect-metadata');
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { Client } = require('pg');
const { ConfigService } = require('@nestjs/config');

const url = process.env.LINKS_TEST_DATABASE_URL;
if (!url)
  throw Error('Use LINKS_TEST_DATABASE_URL with a disposable test PostgreSQL.');
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw Error('Only local test database hosts are allowed');

const src = `${__dirname}/../../src`;
const load = (path) => require(`${src}/${path}`);
const ml = 'marketplace-connectors/mercado-livre';
const { MercadoLivreApiClient } = load(`${ml}/mercado-livre-api.client`);
const { MercadoLivreConnector } = load(`${ml}/mercado-livre.connector`);
const { MercadoLivreProcessor } = load(`${ml}/mercado-livre.processor`);
const { MercadoLivreListingRefreshService } = load(
  `${ml}/mercado-livre-listing-refresh.service`,
);
const { MarketplaceListing } = load(
  `${ml}/entities/marketplace-listing.entity`,
);
const { ProductMarketplaceLinksService } = load(
  'product-marketplace-links/product-marketplace-links.service',
);
const { ProductMarketplaceLink } = load(
  'product-marketplace-links/entities/product-marketplace-link.entity',
);
const { ProductMarketplaceLinkAudit } = load(
  'product-marketplace-links/entities/product-marketplace-link-audit.entity',
);

const name = `links_test_${randomUUID().replace(/-/g, '')}`;
const admin = new Client({ connectionString: url });
let db, server;

/** Inserts a row, filling the required columns the test does not care about. */
async function create(table, data) {
  const columns = await db.query(
    `SELECT column_name,data_type,is_nullable,column_default,udt_name
       FROM information_schema.columns WHERE table_name=$1`,
    [table],
  );
  for (const c of columns) {
    if (
      c.column_name in data ||
      c.is_nullable === 'YES' ||
      c.column_default !== null
    )
      continue;
    if (c.data_type === 'uuid') data[c.column_name] = randomUUID();
    else if (c.data_type.includes('timestamp'))
      data[c.column_name] = new Date();
    else if (c.data_type === 'boolean') data[c.column_name] = true;
    else if (['integer', 'numeric', 'bigint'].includes(c.data_type))
      data[c.column_name] = 0;
    else if (c.data_type === 'jsonb') data[c.column_name] = {};
    else if (c.data_type === 'USER-DEFINED')
      data[c.column_name] = (
        await db.query(
          `SELECT enumlabel FROM pg_enum JOIN pg_type ON enumtypid=pg_type.oid
            WHERE typname=$1 ORDER BY enumsortorder LIMIT 1`,
          [c.udt_name],
        )
      )[0].enumlabel;
    else data[c.column_name] = 'test';
  }
  const keys = Object.keys(data);
  const [row] = await db.query(
    `INSERT INTO "${table}"(${keys.map((k) => `"${k}"`).join(',')})
     VALUES(${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
    Object.values(data),
  );
  return row;
}

async function main() {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url);
  target.pathname = `/${name}`;
  db = new DataSource({
    type: 'postgres',
    url: target.toString(),
    entities: [`${src}/**/*.entity.ts`],
    migrations: [`${src}/database/migrations/*.ts`],
    synchronize: false,
  });
  await db.initialize();
  await db.runMigrations();

  // What the fake Mercado Livre answers, and how many times it was asked.
  const provider = { status: 200, item: null, calls: 0 };
  server = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/items/MLB4852804973');
    provider.calls++;
    res.writeHead(provider.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(provider.item ?? { message: 'error' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const item = (extra) => ({
    id: 'MLB4852804973',
    title: 'Kit 12',
    status: 'active',
    price: 100,
    currency_id: 'BRL',
    available_quantity: 1,
    category_id: 'MLB1',
    seller_id: 456,
    seller_custom_field: '0133',
    ...extra,
  });

  const { id: companyId } = await create('companies', {
    legal_name: 'Links',
    trade_name: 'Links',
    document: '11111111111111',
  });
  const { id: otherCompanyId } = await create('companies', {
    legal_name: 'Other',
    trade_name: 'Other',
    document: '22222222222222',
  });
  const { id: userId } = await create('users', {
    name: 'Links',
    email: 'links@example.test',
    password_hash: 'test',
  });
  await create('company_members', {
    company_id: companyId,
    user_id: userId,
  });
  const { id: channelId } = await create('sales_channels', {
    code: 'MERCADO_LIVRE',
    name: 'Mercado Livre',
    type: 'MARKETPLACE',
  });
  const { id: connectionId } = await create('sales_channel_connections', {
    company_id: companyId,
    sales_channel_id: channelId,
    external_account_id: '456',
    display_name: 'Test',
    status: 'CONNECTED',
    created_by_user_id: userId,
  });
  const { id: productId } = await create('products', {
    company_id: companyId,
    sku: '0133',
    name: 'Kit 12',
    status: 'ACTIVE',
  });
  const { id: listingId } = await create('marketplace_listings', {
    company_id: companyId,
    connection_id: connectionId,
    sales_channel_id: channelId,
    external_item_id: 'MLB4852804973',
    external_seller_id: '456',
    external_sku: '0133',
    title: 'Kit 12',
    status: 'paused',
    currency: 'BRL',
    available_quantity: 0,
    last_synced_at: new Date('2026-11-04T22:29:13Z'),
  });
  const { id: linkId } = await create('product_marketplace_links', {
    company_id: companyId,
    product_id: productId,
    marketplace_listing_id: listingId,
    linked_by_user_id: userId,
    status: 'ACTIVE',
  });

  const config = new ConfigService({
    MERCADO_LIVRE_API_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  });
  const api = new MercadoLivreApiClient(config);
  const connector = new MercadoLivreConnector(config, api);
  const listings = db.getRepository(MarketplaceListing);
  const processor = new MercadoLivreProcessor(null, listings);
  const refresh = new MercadoLivreListingRefreshService(
    api,
    connector,
    { validTokens: async () => ({ accessToken: 'token' }) },
    processor,
  );
  const service = new ProductMarketplaceLinksService(
    db,
    db.getRepository(ProductMarketplaceLink),
    db.getRepository(ProductMarketplaceLinkAudit),
    listings,
    null,
    null,
    refresh,
  );
  const validate = (key = randomUUID()) =>
    service.validate(companyId, userId, linkId, key);
  const saved = () => listings.findOneByOrFail({ id: listingId });

  // The channel fails: nothing is presented as validated and the copy is kept.
  provider.status = 400;
  let result = await validate();
  assert.equal(result.lastValidation.status, 'WARNING');
  assert.match(result.lastValidation.message, /Não foi possível consultar/);
  assert.match(result.lastValidation.message, /04\/11\/2026,? 19:29/);
  assert.equal((await saved()).status, 'paused');
  console.log('PASS channel failure is reported with the age of the data');

  // The reported case: paused in Omni since November, active in the channel.
  provider.status = 200;
  provider.item = item();
  const key = randomUUID();
  result = await validate(key);
  assert.equal(result.lastValidation.status, 'VALID');
  assert.equal(result.listing.status, 'active');
  assert.equal(result.listing.availableQuantity, 1);
  assert.ok(Date.now() - (await saved()).lastSyncedAt.getTime() < 60_000);
  console.log('PASS outdated listing is refreshed and validated');

  // A failure right after a good answer must not keep the green result.
  provider.status = 400;
  assert.equal((await validate()).lastValidation.status, 'WARNING');

  // Repeating the request replays the answer without calling the channel.
  const calls = provider.calls;
  assert.equal((await validate(key)).lastValidation.status, 'VALID');
  assert.equal(provider.calls, calls);
  console.log('PASS idempotent replay does not query the channel');

  provider.status = 200;
  provider.item = item({ status: 'paused', sub_status: ['out_of_stock'] });
  result = await validate();
  assert.equal(result.lastValidation.status, 'WARNING');
  assert.match(result.lastValidation.message, /por falta de estoque/);
  provider.item = item({ status: 'paused', sub_status: ['paused_by_seller'] });
  assert.match((await validate()).lastValidation.message, /Reative por lá/);
  console.log('PASS paused listing explains what to do');

  provider.status = 404;
  provider.item = null;
  result = await validate();
  assert.equal(result.lastValidation.status, 'INVALID');
  assert.match(result.lastValidation.message, /não foi encontrado/);
  console.log('PASS removed listing is invalid');

  // Neither another company nor a disconnected account reaches the channel.
  const before = provider.calls;
  await assert.rejects(
    service.validate(otherCompanyId, userId, linkId, randomUUID()),
    /Vínculo não encontrado/,
  );
  await db.query(
    `UPDATE sales_channel_connections SET status='DISCONNECTED' WHERE id=$1`,
    [connectionId],
  );
  assert.equal((await validate()).lastValidation.status, 'INVALID');
  assert.equal(provider.calls, before);
  console.log('PASS company isolation and disconnected account');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    server?.close();
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });
