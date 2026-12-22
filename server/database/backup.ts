import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const databasePath = path.resolve(
  process.env.PULSEGRID_DB_PATH || path.join(process.cwd(), 'data', 'pulsegrid.db')
);
const retentionDays = Number(process.env.PULSEGRID_BACKUP_RETENTION_DAYS || 14);

if (!Number.isInteger(retentionDays) || retentionDays < 1) {
  throw new Error('PULSEGRID_BACKUP_RETENTION_DAYS must be a positive whole number.');
}

if (!fs.existsSync(databasePath)) {
  throw new Error(`Database file does not exist: ${databasePath}`);
}

const backupDirectory = path.resolve(
  process.env.PULSEGRID_BACKUP_DIR || path.join(path.dirname(databasePath), 'backups')
);
fs.mkdirSync(backupDirectory, { recursive: true });

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = path.join(backupDirectory, `goforgrow-${timestamp}.db`);
const database = new Database(databasePath);

try {
  await database.backup(backupPath);
} finally {
  database.close();
}

const retentionCutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
for (const name of fs.readdirSync(backupDirectory)) {
  if (!/^goforgrow-\d{4}-\d{2}-\d{2}T.*\.db$/.test(name)) continue;
  const filePath = path.join(backupDirectory, name);
  if (fs.statSync(filePath).mtimeMs < retentionCutoff) {
    fs.unlinkSync(filePath);
  }
}

