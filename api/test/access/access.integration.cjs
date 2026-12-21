// Boots the real HTTP routes for sign-up, login and access control against a
// disposable database, with a fake mail service.
require('reflect-metadata');
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { DataSource } = require('typeorm');
const { hash } = require('bcrypt');
const request = require('supertest');
const cookieParser = require('cookie-parser');
const { Test } = require('@nestjs/testing');
const { ValidationPipe } = require('@nestjs/common');
const { ConfigModule } = require('@nestjs/config');
const { TypeOrmModule } = require('@nestjs/typeorm');
const { AuthModule } = require('../../src/auth/auth.module');
const { MailService } = require('../../src/mail/mail.service');

const url = process.env.ACCESS_TEST_DATABASE_URL;
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
  throw Error('ACCESS_TEST_DATABASE_URL must reference a disposable local PostgreSQL');
const database = 'access_test_' + randomUUID().replaceAll('-', '');
const target = new URL(url);
target.pathname = '/' + database;
const admin = new Client({ connectionString: url });
const password = 'Synthetic-Password-1';
const sent = [];
const mail = {
  sendEmailVerification: async (_name, email, token) => void sent.push({ kind: 'verify', email, token }),
  sendInvite: async (email, token) => (sent.push({ kind: 'invite', email, token }), true),
  sendAccessApproved: async (_name, email) => (sent.push({ kind: 'approved', email }), true),
  sendAccessRequest: async (to, _name, email) => (sent.push({ kind: 'request', to, email }), true),
};
const last = (kind, email) => sent.filter((m) => m.kind === kind && m.email === email).at(-1);
let db;
const apps = [];

async function boot(mode) {
  const values = {
    NODE_ENV: 'test',
    REGISTRATION_MODE: mode,
    PLATFORM_ADMIN_EMAILS: ' Owner@Example.test ',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    JWT_REFRESH_MAX_AGE_MS: 604800000,
    EMAIL_VERIFICATION_EXPIRES_IN_MINUTES: 30,
    SMTP_HOST: 'localhost', SMTP_PORT: 1, SMTP_SECURE: false,
  };
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => values] }),
      TypeOrmModule.forRoot({ type: 'postgres', url: target.toString(), entities: [__dirname + '/../../src/**/*.entity.ts'] }),
      AuthModule,
    ],
  }).overrideProvider(MailService).useValue(mail).compile();
  const app = module.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  apps.push(app);
  return request(app.getHttpServer());
}

(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}"`);
  db = new DataSource({ type: 'postgres', url: target.toString(), entities: [__dirname + '/../../src/**/*.entity.ts'], migrations: [__dirname + '/../../src/database/migrations/*.ts'] });
  await db.initialize();
  await db.runMigrations();

  // Accounts from before the migration keep working.
  while (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='access_status'`).then((r) => r.length))
    await db.undoLastMigration();
  await db.query(`INSERT INTO users(name,email,password_hash,email_verified_at) VALUES('Old','old@example.test',$1,now())`, [await hash(password, 4)]);
  await db.runMigrations();
  const api = await boot('approval');
  const login = (email, client = api) => client.post('/auth/login').send({ email, password });
  await login('old@example.test').expect(200);
  console.log('PASS existing accounts stay approved after the migration');

  // Stranger: signs up, confirms the e-mail and still cannot enter.
  await api.get('/auth/registration').expect(200, { mode: 'approval' });
  const signUp = (email, extra = {}, client = api) => client.post('/auth/register').send({ name: 'Test person', email, password, ...extra });
  await signUp('stranger@example.test').expect(201);
  const confirmed = await api.post('/auth/verify-email').send({ token: last('verify', 'stranger@example.test').token }).expect(200);
  assert.match(confirmed.body.message, /aguarda aprovação/);
  assert.equal(last('request', 'stranger@example.test').to, 'owner@example.test');
  assert.equal((await login('stranger@example.test').expect(403)).body.code, 'ACCOUNT_PENDING_APPROVAL');
  console.log('PASS new account waits for approval and the administrator is told');

  // Extra fields cannot be used to approve oneself.
  await signUp('cheat@example.test', { accessStatus: 'APPROVED' }).expect(400);

  // The listed administrator still has to prove the e-mail address.
  await signUp('owner@example.test').expect(201);
  assert.equal((await login('owner@example.test').expect(403)).body.code, 'EMAIL_NOT_VERIFIED');
  await api.post('/auth/verify-email').send({ token: last('verify', 'owner@example.test').token }).expect(200);
  const owner = (await login('owner@example.test').expect(200)).body;
  assert.equal(owner.user.isPlatformAdmin, true);
  const as = (session) => ({ Authorization: `Bearer ${session.accessToken}` });
  console.log('PASS listed administrator enters after confirming the e-mail');

  const common = (await login('old@example.test').expect(200)).body;
  assert.equal(common.user.isPlatformAdmin, false);
  await api.get('/admin/access/users').expect(401);
  for (const [method, path] of [['get', 'users'], ['get', 'invites'], ['post', 'invites'], ['patch', `users/${common.user.id}`], ['delete', `invites/${randomUUID()}`]])
    await api[method](`/admin/access/${path}`).set(as(common)).send({}).expect(403);
  console.log('PASS access routes are closed to ordinary accounts');

  const list = (await api.get('/admin/access/users').set(as(owner)).expect(200)).body;
  const stranger = list.find((u) => u.email === 'stranger@example.test');
  assert.equal(stranger.accessStatus, 'PENDING');
  assert.ok(!JSON.stringify(list).match(/hash/i));
  const setStatus = (id, status) => api.patch(`/admin/access/users/${id}`).set(as(owner)).send({ status });
  await setStatus(stranger.id, 'APPROVED').expect(200);
  assert.ok(last('approved', 'stranger@example.test'));
  const entered = await login('stranger@example.test').expect(200);
  await api.get('/auth/me').set(as(entered.body)).expect(200);
  await setStatus(stranger.id, 'BLOCKED').expect(200);
  await api.get('/auth/me').set(as(entered.body)).expect(401);
  await api.post('/auth/refresh').set('Cookie', entered.headers['set-cookie']).expect(401);
  assert.equal((await login('stranger@example.test').expect(403)).body.code, 'ACCOUNT_BLOCKED');
  await setStatus(owner.user.id, 'BLOCKED').expect(409);
  await setStatus(stranger.id, 'PENDING').expect(400);
  console.log('PASS approve lets in; block ends the open session at once');

  // Invitations, in the strict mode.
  const strict = await boot('invite');
  assert.equal((await signUp('walkin@example.test', {}, strict).expect(403)).body.code, 'REGISTRATION_CLOSED');
  assert.equal((await signUp('old@example.test', {}, strict).expect(403)).body.code, 'REGISTRATION_CLOSED');
  const invite = (email) => strict.post('/admin/access/invites').set(as(owner)).send({ email });
  await invite('Guest@Example.test').expect(201);
  const firstToken = last('invite', 'guest@example.test').token;
  await invite('guest@example.test').expect(201);
  const token = last('invite', 'guest@example.test').token;
  await invite('old@example.test').expect(409);
  const invites = (await strict.get('/admin/access/invites').set(as(owner)).expect(200)).body;
  assert.equal(invites.length, 1);
  assert.equal(invites[0].tokenHash, undefined);
  await signUp('guest@example.test', { inviteToken: firstToken }, strict).expect(400);
  await signUp('other@example.test', { inviteToken: token }, strict).expect(400);
  const race = await Promise.all([1, 2].map(() => signUp('guest@example.test', { inviteToken: token }, strict)));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 400]);
  await login('guest@example.test', strict).expect(200);
  console.log('PASS invite works once, only for its own e-mail, without approval');

  await invite('late@example.test').expect(201);
  await db.query(`UPDATE access_invites SET expires_at=now()-interval '1 minute' WHERE email='late@example.test'`);
  await signUp('late@example.test', { inviteToken: last('invite', 'late@example.test').token }, strict).expect(400);
  await invite('gone@example.test').expect(201);
  const gone = (await strict.get('/admin/access/invites').set(as(owner))).body.find((i) => i.email === 'gone@example.test');
  await strict.delete(`/admin/access/invites/${gone.id}`).set(as(owner)).expect(204);
  await signUp('gone@example.test', { inviteToken: last('invite', 'gone@example.test').token }, strict).expect(400);
  console.log('PASS expired and cancelled invites are refused');

  const open = await boot('open');
  await signUp('free@example.test', {}, open).expect(201);
  await open.post('/auth/verify-email').send({ token: last('verify', 'free@example.test').token }).expect(200);
  await login('free@example.test', open).expect(200);
  console.log('PASS open mode keeps the previous behaviour');
  console.log('ALL ACCESS INTEGRATION CHECKS PASSED');
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const app of apps) await app.close();
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.end();
  });
