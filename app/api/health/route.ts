import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { NextResponse } from 'next/server'
import { getPool } from '@/lib/db/pool'

export const dynamic = 'force-dynamic'

// 200 só se o banco responde e a última migration aplicada é a que esta imagem espera
// (maior arquivo em db/migrations). Usado pelo healthcheck do Swarm/Traefik.
export async function GET() {
  try {
    const pool = getPool()
    await pool.query('select 1')

    const files = (await readdir(join(process.cwd(), 'db', 'migrations'))).filter((f) => f.endsWith('.sql')).sort()
    const expected = files.at(-1)?.replace(/\.sql$/, '') ?? null

    const { rows } = await pool.query<{ version: string }>(
      'select max(version) as version from schema_migrations'
    )
    const applied = rows[0]?.version ?? null

    if (applied !== expected) {
      return NextResponse.json({ ok: false, applied, expected }, { status: 503 })
    }
    return NextResponse.json({ ok: true, version: applied })
  } catch (err) {
    console.error('[health]', err)
    return NextResponse.json({ ok: false }, { status: 503 })
  }
}
