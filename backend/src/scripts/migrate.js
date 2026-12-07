// Applies database/migrations to the configured database (the server also does this on start).
// Usage: npm run db:migrate                                    -> database from backend/.env
//        DATABASE_URL="<external url>" DB_SSL=true npm run db:migrate -> another database
require('dotenv').config({ quiet: true });
const db = require('../config/db');
const { runMigrations } = require('../config/migrations');

(async () => {
  const target = process.env.DATABASE_URL
    ? new URL(process.env.DATABASE_URL).host
    : `${process.env.DB_HOST}:${process.env.DB_PORT || 5432}/${process.env.DB_NAME}`;
  console.log(`Migrating database at ${target}`);
  const files = await runMigrations(db);
  console.log(`Done: ${files.length} migration(s).`);
  await db.end();
})().catch(async (error) => {
  console.error(`Migration failed: ${error.message}`);
  await db.end().catch(() => {});
  process.exit(1);
});
