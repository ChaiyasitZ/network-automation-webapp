import crypto from 'crypto';
import { config } from '../config/config.js';

export const ENC_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Resolve a 32-byte encryption key buffer from DEVICE_ENCRYPTION_KEY.
 * Accepts 64-char hex keys directly or derives 32 bytes via SHA-256.
 */
export function getEncryptionKeyBuffer(keyOverride) {
  const rawKey =
    keyOverride !== undefined
      ? keyOverride
      : process.env.DEVICE_ENCRYPTION_KEY || config.security?.deviceEncryptionKey || '';

  if (!rawKey) {
    throw new Error(
      'DEVICE_ENCRYPTION_KEY is not configured. Please set a 64-character hex key in backend/.env'
    );
  }

  if (/^[0-9a-f]{64}$/i.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }

  return crypto.createHash('sha256').update(String(rawKey), 'utf8').digest();
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/**
 * Encrypt sensitive credential strings with AES-256-GCM.
 * Empty values and already-encrypted strings are returned safely.
 */
export function encryptSecret(plaintext, keyOverride) {
  if (plaintext === null || plaintext === undefined || plaintext === '') {
    return plaintext;
  }

  const text = String(plaintext);
  if (isEncryptedSecret(text)) {
    return text;
  }

  const key = getEncryptionKeyBuffer(keyOverride);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt AES-256-GCM encrypted credentials.
 * Plaintext values without the enc:v1: prefix are returned as-is for backward compatibility.
 */
export function decryptSecret(value, keyOverride) {
  if (value === null || value === undefined || value === '') {
    return value;
  }

  if (!isEncryptedSecret(value)) {
    return value;
  }

  const parts = value.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted credential payload');
  }

  const [ivHex, authTagHex, cipherHex] = parts;
  const key = getEncryptionKeyBuffer(keyOverride);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(cipherHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/**
 * Redact Cisco IOS / NX-OS passwords, secrets, SNMP communities, and shared keys from log output.
 */
export function redactCiscoSecrets(text) {
  if (!text || typeof text !== 'string') {
    return text || '';
  }

  return text
    .replace(/(enable\s+(?:secret|password)\s+(?:\d+\s+)?)(\S+)/gi, '$1[REDACTED]')
    .replace(/(username\s+\S+\s+.*?(?:secret|password)\s+(?:\d+\s+)?)(\S+)/gi, '$1[REDACTED]')
    .replace(/((?:^|[\r\n])\s*password\s+(?:\d+\s+)?)(\S+)/gi, '$1[REDACTED]')
    .replace(/(snmp-server\s+community\s+)(\S+)/gi, '$1[REDACTED]')
    .replace(
      /((?:tacacs-server|radius-server|crypto\s+isakmp)\s+key\s+(?:\d+\s+)?)(\S+)/gi,
      '$1[REDACTED]'
    )
    .replace(/(pre-shared-key\s+(?:key\s+)?)(\S+)/gi, '$1[REDACTED]');
}

export default {
  ENC_PREFIX,
  getEncryptionKeyBuffer,
  isEncryptedSecret,
  encryptSecret,
  decryptSecret,
  redactCiscoSecrets,
};
