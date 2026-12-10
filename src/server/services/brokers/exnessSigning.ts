import crypto from 'node:crypto';

/**
 * Exness Partner API request signing (Ed25519), per the Exness API
 * Developer Portal authentication docs. The old HMAC-SHA256 scheme
 * returned 401 AUTH_INVALID_SIGNATURE and must not be used.
 *
 * EXNESS_SECRET_KEY is the 128-character hex signing material generated
 * by Exness: first 32 bytes are the Ed25519 seed, last 32 bytes the
 * public key. A self-generated unencrypted PKCS#8 PEM Ed25519 private
 * key is also accepted.
 */
export function buildExnessSignedHeaders(
  apiKey: string,
  secretMaterial: string,
  method: string,
  pathWithQuery: string,
  bodyText = '',
): Record<string, string> {
  const secret = secretMaterial.trim();
  const timestamp = Date.now();
  const bodyHash = crypto.createHash('sha256').update(bodyText).digest('base64url');
  const payload = {
    api_key: apiKey,
    idempotency_key: '',
    timestamp,
    sign_version: 1,
    method: method.toUpperCase(),
    path: pathWithQuery,
    body_hash: bodyHash,
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  let privateKey: crypto.KeyObject;
  if (/^[0-9a-fA-F]{128}$/.test(secret)) {
    const seed = Buffer.from(secret.slice(0, 64), 'hex');
    const derPrefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    privateKey = crypto.createPrivateKey({
      key: Buffer.concat([derPrefix, seed]),
      format: 'der',
      type: 'pkcs8',
    });
  } else if (secret.includes('BEGIN PRIVATE KEY')) {
    privateKey = crypto.createPrivateKey(secret);
  } else {
    throw new Error(
      'EXNESS_SECRET_KEY must be the 128-character hex signing material from Exness Key Management or a PKCS#8 Ed25519 private key.',
    );
  }
  const signature = crypto.sign(null, payloadBytes, privateKey).toString('base64url');
  return {
    'EXN-API-KEY': apiKey,
    'EXN-TIMESTAMP': String(timestamp),
    'EXN-SIGN-VERSION': '1',
    'EXN-DATA': payloadBytes.toString('base64url'),
    'EXN-SIGN': signature,
    Accept: 'application/json',
  };
}
