import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises';
import { dirname, resolve, sep } from 'path';

const MAGIC = Buffer.from('OFX1');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class FiscalStorageError extends Error {
  constructor(
    readonly code:
      | 'STORAGE_NOT_CONFIGURED'
      | 'STORAGE_WRITE_FAILED'
      | 'STORAGE_NOT_FOUND'
      | 'STORAGE_INTEGRITY_FAILED',
    message: string,
  ) {
    super(message);
  }
}

export const sha256 = (data: Buffer) =>
  createHash('sha256').update(data).digest('hex');

/**
 * Private storage of fiscal files (authorized NF-e XML). Files live outside
 * any public path, under keys the server builds from ids it trusts, and are
 * encrypted with AES-256-GCM using a key derived from the marketplace token
 * key, so a copy of the volume or of a backup alone does not expose them.
 */
@Injectable()
export class FiscalStorageService {
  private readonly root: string;
  private readonly key: Buffer | null;
  private readonly keyVersion: string;
  constructor(config: ConfigService) {
    this.root = resolve(
      config.get<string>('FISCAL_STORAGE_DIR') ||
        config.get<string>('UPLOAD_DIR') ||
        'uploads',
    );
    const raw = config.get<string>('MARKETPLACE_TOKEN_ENCRYPTION_KEY');
    const base = raw ? Buffer.from(raw, 'base64') : null;
    this.keyVersion =
      config.get<string>('MARKETPLACE_TOKEN_ENCRYPTION_KEY_VERSION') ?? 'v1';
    this.key =
      base?.length === 32
        ? Buffer.from(
            hkdfSync('sha256', base, Buffer.alloc(0), 'omni:fiscal-xml:v1', 32),
          )
        : null;
  }

  /** Storage key of a document's XML; never taken from client input. */
  xmlKey(companyId: string, documentId: string) {
    if (!UUID.test(companyId) || !UUID.test(documentId))
      throw new FiscalStorageError(
        'STORAGE_WRITE_FAILED',
        'Identificador inválido.',
      );
    return `fiscal/${companyId.toLowerCase()}/${documentId.toLowerCase()}.xml.enc`;
  }

  /** Encrypts and writes atomically. Returns the plaintext SHA-256. */
  async put(key: string, data: Buffer) {
    if (!this.key)
      throw new FiscalStorageError(
        'STORAGE_NOT_CONFIGURED',
        'A criptografia de arquivos fiscais não está configurada.',
      );
    const path = this.path(key);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const version = Buffer.from(this.keyVersion, 'utf8');
    cipher.setAAD(Buffer.from(key, 'utf8'));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    const file = Buffer.concat([
      MAGIC,
      Buffer.from([version.length]),
      version,
      iv,
      cipher.getAuthTag(),
      body,
    ]);
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(tmp, file, { mode: 0o600, flag: 'wx' });
      await rename(tmp, path);
    } catch {
      await unlink(tmp).catch(() => undefined);
      throw new FiscalStorageError(
        'STORAGE_WRITE_FAILED',
        'Não foi possível gravar o arquivo fiscal.',
      );
    }
    return sha256(data);
  }

  /** Reads, decrypts and checks the expected SHA-256. */
  async get(key: string, expectedSha256: string) {
    if (!this.key)
      throw new FiscalStorageError(
        'STORAGE_NOT_CONFIGURED',
        'A criptografia de arquivos fiscais não está configurada.',
      );
    const path = this.path(key);
    let file: Buffer;
    try {
      file = await readFile(path);
    } catch {
      throw new FiscalStorageError(
        'STORAGE_NOT_FOUND',
        'Arquivo fiscal não encontrado no armazenamento.',
      );
    }
    const integrity = () =>
      new FiscalStorageError(
        'STORAGE_INTEGRITY_FAILED',
        'O arquivo fiscal armazenado não passou na verificação de integridade.',
      );
    if (file.length < 5 || !file.subarray(0, 4).equals(MAGIC))
      throw integrity();
    const vlen = file[4];
    const version = file.subarray(5, 5 + vlen).toString('utf8');
    if (version !== this.keyVersion) throw integrity();
    const at = 5 + vlen;
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        file.subarray(at, at + 12),
      );
      decipher.setAAD(Buffer.from(key, 'utf8'));
      decipher.setAuthTag(file.subarray(at + 12, at + 28));
      const data = Buffer.concat([
        decipher.update(file.subarray(at + 28)),
        decipher.final(),
      ]);
      if (sha256(data) !== expectedSha256) throw integrity();
      return data;
    } catch {
      throw integrity();
    }
  }

  private path(key: string) {
    const path = resolve(this.root, key);
    if (!key.startsWith('fiscal/') || !path.startsWith(this.root + sep))
      throw new FiscalStorageError(
        'STORAGE_WRITE_FAILED',
        'Caminho de armazenamento inválido.',
      );
    return path;
  }
}
