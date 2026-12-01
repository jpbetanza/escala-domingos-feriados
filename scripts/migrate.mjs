// Runner de migrations (Node puro + pg, sem ORM).
// Aplica db/migrations/*.sql em ordem alfabética, cada arquivo numa transação,
// registrando em schema_migrations. Um pg_advisory_lock evita corrida entre
// réplicas. Sai com código 1 se algo falhar.
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations')
const LOCK_KEY = 727_001 // chave arbitrária do advisory lock
const CONNECT_TIMEOUT_MS = 60_000
const CONNECT_RETRY_MS = 2_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function connectWithRetry(connectionString) {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString })
    try {
      await client.connect()
      return client
    } catch (err) {
      await client.end().catch(() => {})
      if (Date.now() >= deadline) throw err
      console.log(`[migrate] banco indisponível (tentativa ${attempt}): ${err.message}`)
      await sleep(CONNECT_RETRY_MS)
    }
  }
}

async function main() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL não definida')

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()
  const client = await connectWithRetry(connectionString)

  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_KEY])
    await client.query(`
      create table if not exists schema_migrations (
        version    text primary key,
        applied_at timestamptz not null default now()
      )
    `)
    const { rows } = await client.query('select version from schema_migrations')
    const applied = new Set(rows.map((r) => r.version))

    for (const file of files) {
      const version = file.replace(/\.sql$/, '')
      if (applied.has(version)) continue
      console.log(`[migrate] aplicando ${file}`)
      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8')
      try {
        await client.query('begin')
        await client.query(sql)
        await client.query('insert into schema_migrations (version) values ($1)', [version])
        await client.query('commit')
      } catch (err) {
        await client.query('rollback').catch(() => {})
        throw new Error(`falha em ${file}: ${err.message}`)
      }
    }
    console.log('[migrate] ok')
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {})
    await client.end().catch(() => {})
  }
}

main().catch((err) => {
  console.error(`[migrate] ${err.message}`)
  process.exit(1)
})
