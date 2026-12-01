import { Pool } from 'pg'

// Único pool do processo (singleton em globalThis para sobreviver ao HMR do dev).
// Lazy: nada conecta no import, então o `next build` passa sem banco. O Pool só
// abre conexão na primeira query.
const globalForPool = globalThis as unknown as { __escalaPool?: Pool }

export function getPool(): Pool {
  if (!globalForPool.__escalaPool) {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
    })
    // Sem este handler, erro em conexão ociosa derruba o processo.
    pool.on('error', (err) => console.error('[pg pool]', err))
    globalForPool.__escalaPool = pool
  }
  return globalForPool.__escalaPool
}
