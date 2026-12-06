import crypto from 'crypto';
import { config } from '../config/config.js';

export const ENC_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function resolveKeyBuffer(rawKey, envName = 'DEVICE_ENCRYPTION_KEY') {
  if (!rawKey) {
    throw new Error(
      `${envName} is not configured. Please set a 64-character hex key in backend/.env`
    );
  }

  if (/^[0-9a-f]{64}$/i.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }

  return crypto.createHash('sha256').update(String(rawKey), 'utf8').digest();
}

/**
 * Resolve a 32-byte encryption key buffer from DEVICE_ENCRYPTION_KEY.
 * Accepts 64-char hex keys directly or derives 32 bytes via SHA-256.
 */
export function getEncryptionKeyBuffer(keyOverride) {
  const rawKey =
    keyOverride !== undefined
      ? keyOverride
      : process.env.DEVICE_ENCRYPTION_KEY || config.security?.deviceEncryptionKey || '';

  return resolveKeyBuffer(rawKey, 'DEVICE_ENCRYPTION_KEY');
}

/**
 * Resolve a 32-byte encryption key buffer for configuration backups.
 * Uses BACKUP_ENCRYPTION_KEY when configured, falling back to DEVICE_ENCRYPTION_KEY.
 */
export function getBackupEncryptionKeyBuffer(keyOverride) {
  const rawKey =
    keyOverride !== undefined
      ? keyOverride
      : process.env.BACKUP_ENCRYPTION_KEY ||
        config.security?.backupEncryptionKey ||
        process.env.DEVICE_ENCRYPTION_KEY ||
        config.security?.deviceEncryptionKey ||
        '';

  return resolveKeyBuffer(rawKey, 'BACKUP_ENCRYPTION_KEY (or DEVICE_ENCRYPTION_KEY)');
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/**
 * Encrypt sensitive strings with AES-256-GCM.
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

  const key = Buffer.isBuffer(keyOverride) ? keyOverride : getEncryptionKeyBuffer(keyOverride);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt AES-256-GCM encrypted strings.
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
  const key = Buffer.isBuffer(keyOverride) ? keyOverride : getEncryptionKeyBuffer(keyOverride);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(cipherHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/**
 * Encrypt Cisco running/startup/deployed configurations at rest using BACKUP_ENCRYPTION_KEY
 * (falling back to DEVICE_ENCRYPTION_KEY when no separate backup key is configured).
 */
export function encryptBackupConfig(plaintext, keyOverride) {
  if (plaintext === null || plaintext === undefined || plaintext === '') {
    return plaintext;
  }

  const text = String(plaintext);
  if (isEncryptedSecret(text)) {
    return text;
  }

  const key = Buffer.isBuffer(keyOverride) ? keyOverride : getBackupEncryptionKeyBuffer(keyOverride);
  return encryptSecret(text, key);
}

/**
 * Decrypt Cisco configurations at rest.
 * - Unencrypted legacy plaintext configs are returned as-is.
 * - If BACKUP_ENCRYPTION_KEY fails auth-tag verification and a distinct DEVICE_ENCRYPTION_KEY
 *   is configured, falls back to DEVICE_ENCRYPTION_KEY for seamless key-split transitions.
 */
export function decryptBackupConfig(value, keyOverride) {
  if (value === null || value === undefined || value === '') {
    return value;
  }

  if (!isEncryptedSecret(value)) {
    return value;
  }

  const primaryKey = Buffer.isBuffer(keyOverride)
    ? keyOverride
    : getBackupEncryptionKeyBuffer(keyOverride);

  try {
    return decryptSecret(value, primaryKey);
  } catch (primaryErr) {
    if (keyOverride === undefined) {
      const deviceRaw =
        process.env.DEVICE_ENCRYPTION_KEY || config.security?.deviceEncryptionKey || '';
      const backupRaw =
        process.env.BACKUP_ENCRYPTION_KEY || config.security?.backupEncryptionKey || '';
      if (deviceRaw && backupRaw && deviceRaw !== backupRaw) {
        try {
          return decryptSecret(value, getEncryptionKeyBuffer());
        } catch {
          // Re-throw primary error below
        }
      }
    }
    throw primaryErr;
  }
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
  getBackupEncryptionKeyBuffer,
  isEncryptedSecret,
  encryptSecret,
  decryptSecret,
  encryptBackupConfig,
  decryptBackupConfig,
  redactCiscoSecrets,
};
