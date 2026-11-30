/**
 * Backup Ticketing / WhatsApp-Posteingang
 *
 * Sichert:
 *   - whatsapp-inbox.json          (Tickets, Chats, Status)
 *   - whatsapp-inbox-groups.json
 *   - ticket-question-config.json
 *   - auto-question-flow.json
 *   - ticketing-anweisung.json
 *   - uploads/whatsapp/            (Medien, optional mit --no-media weglassen)
 *
 * Ausführung (auf dem Server, im Ordner server/):
 *   npm run backup-ticketing
 *   BACKUP_DIR=/root/backups/ticketing npm run backup-ticketing
 *   KEEP_DAYS=14 npm run backup-ticketing
 *   npm run backup-ticketing -- --no-media
 *
 * Cron (täglich 03:15, Beispiel):
 *   15 3 * * * cd /root/az-handy.berlin-Anwendung/server && BACKUP_DIR=/root/backups/ticketing KEEP_DAYS=14 /usr/bin/npm run backup-ticketing >> /var/log/ticketing-backup.log 2>&1
 */
import '../loadEnv.js';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDataDir, ensureDataDir } from '../utils/filePersistence.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TICKETING_FILES = [
  'whatsapp-inbox.json',
  'whatsapp-inbox-groups.json',
  'ticket-question-config.json',
  'auto-question-flow.json',
  'ticketing-anweisung.json'
];

function timestampLabel() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function parseKeepDays() {
  const fromArg = process.argv.find((a) => a.startsWith('--keep-days='));
  const raw = fromArg ? fromArg.slice('--keep-days='.length) : (process.env.KEEP_DAYS || '14');
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 14;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} K`;
  if (n < 1024 ** 3) return `${(n / (1024 ** 2)).toFixed(1)} M`;
  return `${(n / (1024 ** 3)).toFixed(1)} G`;
}

function countInboxTickets(inboxPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(inboxPath, 'utf-8'));
    const tickets = Array.isArray(raw?.tickets) ? raw.tickets : (Array.isArray(raw) ? raw : []);
    return tickets.length;
  } catch {
    return null;
  }
}

function pruneOldBackups(backupDir, keepDays) {
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(backupDir)) {
    if (!/^ticketing-backup-.*\.(tar\.gz|tgz)$/i.test(name)) continue;
    const full = path.join(backupDir, name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) {
        fs.unlinkSync(full);
        removed += 1;
        console.log(`🧹 Alt gelöscht: ${name}`);
      }
    } catch (_) {}
  }
  return removed;
}

function main() {
  ensureDataDir();
  const dataDir = getDataDir();
  const includeMedia = !process.argv.includes('--no-media');
  const keepDays = parseKeepDays();
  const backupDir =
    process.env.BACKUP_DIR
    || path.join(dataDir, 'backups', 'ticketing');

  fs.mkdirSync(backupDir, { recursive: true });

  const label = timestampLabel();
  const archiveName = `ticketing-backup-${label}.tar.gz`;
  const archivePath = path.join(backupDir, archiveName);
  const manifestName = `ticketing-backup-${label}.manifest.json`;
  const manifestPath = path.join(backupDir, manifestName);

  const existingFiles = TICKETING_FILES.filter((name) => fs.existsSync(path.join(dataDir, name)));
  const missingFiles = TICKETING_FILES.filter((name) => !existingFiles.includes(name));
  const mediaDirRel = path.join('uploads', 'whatsapp');
  const mediaDirAbs = path.join(dataDir, mediaDirRel);
  const hasMedia = includeMedia && fs.existsSync(mediaDirAbs);

  if (!existingFiles.includes('whatsapp-inbox.json')) {
    console.error(`❌ whatsapp-inbox.json fehlt unter ${dataDir}`);
    process.exit(1);
  }

  const tarArgs = ['-czf', archivePath, '-C', dataDir, ...existingFiles];
  if (hasMedia) tarArgs.push(mediaDirRel);

  console.log('📦 Ticketing-Backup startet…');
  console.log(`   Daten:  ${dataDir}`);
  console.log(`   Ziel:   ${archivePath}`);
  console.log(`   Medien: ${hasMedia ? 'ja' : (includeMedia ? 'keine Dateien' : 'übersprungen (--no-media)')}`);

  const tar = spawnSync('tar', tarArgs, { encoding: 'utf-8' });
  if (tar.status !== 0) {
    console.error('❌ tar fehlgeschlagen:', (tar.stderr || tar.error?.message || '').trim());
    process.exit(1);
  }

  const inboxPath = path.join(dataDir, 'whatsapp-inbox.json');
  const ticketCount = countInboxTickets(inboxPath);
  const archiveSize = fs.statSync(archivePath).size;

  const manifest = {
    type: 'ticketing-backup',
    app: 'az-handy.berlin',
    exportedAt: new Date().toISOString(),
    dataDir,
    archive: archiveName,
    archiveBytes: archiveSize,
    keepDays,
    includeMedia: hasMedia,
    files: existingFiles,
    missingFiles,
    mediaDir: hasMedia ? mediaDirRel : null,
    stats: {
      ticketCount
    }
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

  const pruned = pruneOldBackups(backupDir, keepDays);

  console.log('');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('✅ Ticketing-Backup erstellt');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`📁 Archiv:   ${archivePath}`);
  console.log(`📄 Manifest: ${manifestPath}`);
  console.log(`📊 Tickets:  ${ticketCount == null ? '—' : ticketCount}`);
  console.log(`💾 Größe:    ${formatBytes(archiveSize)}`);
  console.log(`🧹 Retention: ${keepDays} Tage (${pruned} alte Archive entfernt)`);
  if (missingFiles.length) {
    console.log(`⚠️  Fehlend (übersprungen): ${missingFiles.join(', ')}`);
  }
  console.log('');
  console.log('Wiederherstellen (Beispiel):');
  console.log(`  cd ${dataDir}`);
  console.log(`  tar -xzf ${archivePath}`);
  console.log('  # danach: pm2 reload az-api --update-env');
}

main();
