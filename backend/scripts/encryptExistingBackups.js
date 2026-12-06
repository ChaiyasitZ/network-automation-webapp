#!/usr/bin/env node
/**
 * One-time migration CLI to encrypt pre-existing plaintext Cisco configurations
 * in Supabase (`configuration_backups.running_config`, `startup_config`, and
 * `configuration_histories.deployed_config`) using AES-256-GCM.
 *
 * Usage:
 *   node scripts/encryptExistingBackups.js --dry-run
 *   node scripts/encryptExistingBackups.js
 */
import '../config/config.js';
import { getSupabaseClient } from '../lib/supabase.js';
import {
  encryptBackupConfig,
  getBackupEncryptionKeyBuffer,
  isEncryptedSecret,
} from '../utils/crypto.js';

const PAGE_SIZE = 100;
const isDryRun = process.argv.includes('--dry-run');

export async function encryptBackupsTable(supabase, { dryRun = false } = {}) {
  const stats = { scanned: 0, encrypted: 0, skipped: 0, errors: 0 };
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('configuration_backups')
      .select('id, running_config, startup_config')
      .order('created_at', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;

    for (const row of data) {
      stats.scanned += 1;
      const updates = {};

      if (row.running_config && !isEncryptedSecret(row.running_config)) {
        updates.running_config = encryptBackupConfig(row.running_config);
      }
      if (row.startup_config && !isEncryptedSecret(row.startup_config)) {
        updates.startup_config = encryptBackupConfig(row.startup_config);
      }

      if (Object.keys(updates).length === 0) {
        stats.skipped += 1;
        continue;
      }

      if (dryRun) {
        stats.encrypted += 1;
        continue;
      }

      const { error: updateErr } = await supabase
        .from('configuration_backups')
        .update(updates)
        .eq('id', row.id);

      if (updateErr) {
        stats.errors += 1;
        console.error(`❌ Failed to encrypt backup ${row.id}:`, updateErr.message);
      } else {
        stats.encrypted += 1;
      }
    }

    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return stats;
}

export async function encryptHistoriesTable(supabase, { dryRun = false } = {}) {
  const stats = { scanned: 0, encrypted: 0, skipped: 0, errors: 0 };
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('configuration_histories')
      .select('id, deployed_config')
      .not('deployed_config', 'is', null)
      .order('created_at', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;

    for (const row of data) {
      stats.scanned += 1;
      if (!row.deployed_config || isEncryptedSecret(row.deployed_config)) {
        stats.skipped += 1;
        continue;
      }

      if (dryRun) {
        stats.encrypted += 1;
        continue;
      }

      const { error: updateErr } = await supabase
        .from('configuration_histories')
        .update({ deployed_config: encryptBackupConfig(row.deployed_config) })
        .eq('id', row.id);

      if (updateErr) {
        stats.errors += 1;
        console.error(`❌ Failed to encrypt history ${row.id}:`, updateErr.message);
      } else {
        stats.encrypted += 1;
      }
    }

    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return stats;
}

async function main() {
  // Validate encryption key before touching database
  getBackupEncryptionKeyBuffer();

  const supabase = getSupabaseClient();
  console.log(
    `🔐 Starting backup encryption migration${isDryRun ? ' (DRY RUN — no writes)' : ''}...`
  );

  const backupStats = await encryptBackupsTable(supabase, { dryRun: isDryRun });
  console.log(
    `📦 configuration_backups — scanned: ${backupStats.scanned}, ${isDryRun ? 'would encrypt' : 'encrypted'}: ${backupStats.encrypted}, already encrypted/empty: ${backupStats.skipped}, errors: ${backupStats.errors}`
  );

  const historyStats = await encryptHistoriesTable(supabase, { dryRun: isDryRun });
  console.log(
    `📜 configuration_histories — scanned: ${historyStats.scanned}, ${isDryRun ? 'would encrypt' : 'encrypted'}: ${historyStats.encrypted}, already encrypted/empty: ${historyStats.skipped}, errors: ${historyStats.errors}`
  );

  const totalErrors = backupStats.errors + historyStats.errors;
  if (totalErrors > 0) {
    console.error(`⚠️ Completed with ${totalErrors} error(s).`);
    process.exit(1);
  }

  console.log('✅ Backup encryption migration finished cleanly.');
}

// Run when invoked directly via node CLI
const isDirectExecution =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isDirectExecution) {
  main().catch((err) => {
    console.error('❌ Migration failed:', err.message);
    process.exit(1);
  });
}
