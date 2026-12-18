import { ConfigService } from '@nestjs/config';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  FiscalStorageError,
  FiscalStorageService,
  sha256,
} from './fiscal-storage.service';

describe('FiscalStorageService', () => {
  let dir: string;
  const make = (key: string | undefined = randomBytes(32).toString('base64')) =>
    new FiscalStorageService(
      new ConfigService({
        FISCAL_STORAGE_DIR: dir,
        MARKETPLACE_TOKEN_ENCRYPTION_KEY: key,
      }),
    );
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return null;
    } catch (e) {
      return e instanceof FiscalStorageError ? e.code : 'other';
    }
  };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fiscal-storage-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('stores encrypted, private files and reads them back', async () => {
    const storage = make();
    const key = storage.xmlKey(randomUUID(), randomUUID());
    const data = Buffer.from('<nfeProc>dados sensiveis</nfeProc>');
    const hash = await storage.put(key, data);
    expect(hash).toBe(sha256(data));
    const raw = await readFile(join(dir, key));
    expect(raw.includes(Buffer.from('sensiveis'))).toBe(false);
    expect((await stat(join(dir, key))).mode & 0o777).toBe(0o600);
    expect((await storage.get(key, hash)).equals(data)).toBe(true);
  });
  it('detects tampering, missing files and wrong keys', async () => {
    const storage = make();
    const key = storage.xmlKey(randomUUID(), randomUUID());
    const hash = await storage.put(key, Buffer.from('<a/>'));
    expect(await code(storage.get(key, '0'.repeat(64)))).toBe(
      'STORAGE_INTEGRITY_FAILED',
    );
    expect(await code(make().get(key, hash))).toBe('STORAGE_INTEGRITY_FAILED');
    const raw = await readFile(join(dir, key));
    raw[raw.length - 1] ^= 1;
    await writeFile(join(dir, key), raw);
    expect(await code(storage.get(key, hash))).toBe('STORAGE_INTEGRITY_FAILED');
    const other = storage.xmlKey(randomUUID(), randomUUID());
    expect(await code(storage.get(other, hash))).toBe('STORAGE_NOT_FOUND');
  });
  it('binds the ciphertext to its key: a copy under another document fails', async () => {
    const storage = make();
    const a = storage.xmlKey(randomUUID(), randomUUID());
    const b = storage.xmlKey(randomUUID(), randomUUID());
    const hash = await storage.put(a, Buffer.from('<a/>'));
    await storage.put(b, Buffer.from('<b/>'));
    await writeFile(join(dir, b), await readFile(join(dir, a)));
    expect(await code(storage.get(b, hash))).toBe('STORAGE_INTEGRITY_FAILED');
  });
  it('refuses unsafe keys and missing encryption key', async () => {
    const storage = make();
    expect(() => storage.xmlKey('../x', randomUUID())).toThrow(
      FiscalStorageError,
    );
    expect(await code(storage.get('fiscal/../../etc/passwd', 'x'))).toBe(
      'STORAGE_WRITE_FAILED',
    );
    expect(await code(storage.put('products/x.xml', Buffer.from('x')))).toBe(
      'STORAGE_WRITE_FAILED',
    );
    expect(await code(make('').put('fiscal/a.xml', Buffer.from('x')))).toBe(
      'STORAGE_NOT_CONFIGURED',
    );
  });
});
