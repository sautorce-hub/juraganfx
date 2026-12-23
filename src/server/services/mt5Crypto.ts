import crypto from 'node:crypto';

/**
 * Enkripsi password trading MT5 member: AES-256-GCM, kunci dari env
 * MT5_ENCRYPTION_KEY (base64/hex 32 byte) di server saja. Format simpan:
 * v1:<iv b64>:<authTag b64>:<ciphertext b64>. Nilai kunci/password tidak
 * pernah dilog atau dikembalikan ke API.
 */
function loadKey(): Buffer {
  const raw = process.env.MT5_ENCRYPTION_KEY?.trim() || '';
  if (!raw) {
    throw new Error('MT5_ENCRYPTION_KEY belum diatur di server.');
  }
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
  else {
    try {
      const decoded = Buffer.from(raw, 'base64');
      if (decoded.length === 32) key = decoded;
    } catch {
      key = null;
    }
  }
  if (!key || key.length !== 32) {
    throw new Error('MT5_ENCRYPTION_KEY harus 32 byte (base64 atau hex 64 karakter).');
  }
  return key;
}

export function mt5EncryptionConfigured(): boolean {
  try {
    loadKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptMt5Password(plain: string): string {
  const key = loadKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptMt5Password(stored: string): string {
  const key = loadKey();
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Format password MT5 tersimpan tidak dikenal.');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Nomor akun tersamar untuk UI: hanya 2 digit awal + 3 digit akhir. */
export function maskMt5Login(login: string): string {
  const clean = String(login || '');
  if (clean.length <= 5) return '•••';
  return `${clean.slice(0, 2)}•••${clean.slice(-3)}`;
}
