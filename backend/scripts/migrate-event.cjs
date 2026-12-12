const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const direction = process.argv[2];
  if (!['up','down'].includes(direction)) throw new Error('Use up or down');
  const url = process.env.EVENT_DATABASE_URL;
  if (!url || !process.env.DATABASE_URL || url === process.env.DATABASE_URL) throw new Error('EVENT_DATABASE_URL must be a separate database');
  const pool = new Pool({connectionString:url});
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(7100303)');
    await client.query('CREATE TABLE IF NOT EXISTS event_schema_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
    const names=direction==='up'?['001_events','002_case_events','003_life_events','004_mood_clear_events']:['004_mood_clear_events','003_life_events','002_case_events','001_events'];
    for(const name of names){
      const applied = await client.query('SELECT 1 FROM event_schema_migrations WHERE name=$1',[name]);
      if ((direction==='up') !== (applied.rowCount>0)) {
        await client.query(fs.readFileSync(path.join(__dirname,'..','event-migrations',`${name}.${direction}.sql`),'utf8'));
        await client.query(direction==='up'?'INSERT INTO event_schema_migrations(name) VALUES($1)':'DELETE FROM event_schema_migrations WHERE name=$1',[name]);
      }
      process.stdout.write(`${name} ${direction} ok\n`);
    }
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch(error=>{process.stderr.write(`${error.message}\n`);process.exitCode=1;});
