// Applies every SQL file in database/migrations, in name order. Every migration is written to be
// re-runnable (IF NOT EXISTS), so this runs on each server start and brings any database up to date.
const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../database/migrations');
const LOCK_ID = 723_401_155; // pg advisory lock: two instances starting together migrate one at a time

async function runMigrations(db, log = console.log) {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    log(`Migrations skipped: ${MIGRATIONS_DIR} not found`);
    return [];
  }
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    for (const file of files) {
      await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      log(`  migration applied: ${file}`);
    }
    return files;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
}

module.exports = { runMigrations, MIGRATIONS_DIR };
