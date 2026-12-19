import 'dotenv/config'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool } from '../src/db.js'

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url))
const migrationFiles = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort()
const client = await pool.connect()

try {
  await client.query('SELECT pg_advisory_lock(829341721)')
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  for (const filename of migrationFiles) {
    const version = filename.replace(/\.sql$/, '')
    const { rowCount } = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version])
    if (rowCount) {
      console.log(`Already applied ${version}`)
      continue
    }
    const migration = await readFile(new URL(`../migrations/${filename}`, import.meta.url), 'utf8')
    await client.query('BEGIN')
    try {
      await client.query(migration)
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version])
      await client.query('COMMIT')
      console.log(`Applied ${version}`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }
} catch (error) {
  throw error
} finally {
  await client.query('SELECT pg_advisory_unlock(829341721)').catch(() => {})
  client.release()
  await pool.end()
}
