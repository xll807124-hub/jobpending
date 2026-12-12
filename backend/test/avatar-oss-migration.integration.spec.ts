import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const suite = process.env.DATABASE_URL ? describe : describe.skip;

suite('CS-08A isolated migration', () => {
  it('rolls 027 down and up without changing the previous avatar schema', async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      const down = readFileSync(join(__dirname, '../migrations/027_avatar_oss_jobs.down.sql'), 'utf8');
      const up = readFileSync(join(__dirname, '../migrations/027_avatar_oss_jobs.up.sql'), 'utf8');
      await client.query(down);
      expect((await client.query("SELECT to_regclass('avatar_oss_jobs') AS name")).rows[0].name).toBeNull();
      await client.query(up);
      expect((await client.query("SELECT to_regclass('avatar_oss_jobs') AS name")).rows[0].name).toBe('avatar_oss_jobs');
      expect((await client.query("SELECT 1 FROM information_schema.columns WHERE table_name='avatar_reviews' AND column_name='approved_at'")).rowCount).toBe(1);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});
