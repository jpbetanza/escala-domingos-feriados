import type { PoolClient } from 'pg'
import { Vendor, Holiday, Schedule, ScheduleEntry } from '@/types'
import { getPool } from './pool'

// Camada de dados que recebe o `userId` já resolvido pelo chamador.
// NÃO é 'use server': estas funções não são endpoints e nunca podem ser
// expostas ao cliente. Quem chama é responsável por obter o userId de uma fonte
// confiável (scopedUserId() nas Server Actions; `sub` do token no MCP).
// Toda query filtra por user_id e usa só parâmetros ($n), sem interpolação.

export async function loadUserData(userId: string): Promise<{
  vendors: Vendor[]
  holidays: Record<number, Holiday[]>
  schedules: Record<number, Schedule>
}> {
  const pool = getPool()

  const [vendorsRes, holidaysRes, schedulesRes, entriesRes] = await Promise.all([
    pool.query<{ id: string; name: string; active: boolean }>(
      'select id, name, active from escala_vendors where user_id = $1',
      [userId]
    ),
    pool.query<{ id: string; year: number; date: string; name: string; type: string | null }>(
      'select id, year, date, name, type from escala_holidays where user_id = $1',
      [userId]
    ),
    pool.query<{ year: number; vendors_per_day: number }>(
      'select year, vendors_per_day from escala_schedules where user_id = $1',
      [userId]
    ),
    pool.query<EntryRow>(
      'select id, year, date, type, vendor_ids, closed, locked, note, vendors_count from escala_entries where user_id = $1',
      [userId]
    ),
  ])

  const vendors: Vendor[] = vendorsRes.rows.map((r) => ({ id: r.id, name: r.name, active: r.active }))

  const holidays: Record<number, Holiday[]> = {}
  for (const r of holidaysRes.rows) {
    if (!holidays[r.year]) holidays[r.year] = []
    holidays[r.year].push({ id: r.id, date: r.date, name: r.name, type: (r.type ?? 'holiday') as Holiday['type'] })
  }

  const schedules: Record<number, Schedule> = {}
  for (const r of schedulesRes.rows) {
    const yearEntries = entriesRes.rows
      .filter((e) => e.year === r.year)
      .map(rowToEntry)
      .sort((a, b) => a.date.localeCompare(b.date))

    schedules[r.year] = {
      year: r.year,
      vendorsPerDay: r.vendors_per_day as 2 | 3,
      entries: yearEntries,
    }
  }

  return { vendors, holidays, schedules }
}

type EntryRow = {
  id: string
  year: number
  date: string
  type: string
  vendor_ids: string[]
  closed: boolean
  locked: boolean | null
  note: string | null
  vendors_count: number | null
}

function rowToEntry(e: EntryRow): ScheduleEntry {
  return {
    id: e.id,
    date: e.date,
    type: e.type as 'sunday' | 'holiday',
    vendorIds: e.vendor_ids,
    closed: e.closed,
    locked: e.locked ?? false,
    note: e.note ?? undefined,
    vendorsCount: e.vendors_count ?? undefined,
  }
}

/** Admin = e-mail verificado presente em `escala_admins` (mesma regra de authz.isAdmin). */
export async function isAdminUser(userId: string): Promise<boolean> {
  const { rowCount } = await getPool().query(
    `select 1
       from escala_users u
       join escala_admins a on a.email = lower(u.email)
      where u.id = $1 and u.email_verified`,
    [userId]
  )
  return (rowCount ?? 0) > 0
}

export async function getUserEmail(userId: string): Promise<string | null> {
  const { rows } = await getPool().query<{ email: string }>('select email from escala_users where id = $1', [
    userId,
  ])
  return rows[0]?.email ?? null
}

/** Busca por e-mail (case-insensitive). Usada pelo modo admin do MCP. */
export async function findUserByEmail(email: string): Promise<{ id: string; email: string } | null> {
  const { rows } = await getPool().query<{ id: string; email: string }>(
    'select id, email from escala_users where lower(email) = lower($1) limit 1',
    [email.trim()]
  )
  return rows[0] ?? null
}

// ─────────────────────────────────────────────────────────────────────────────
// Edição de uma entry (usada pelo MCP)
// ─────────────────────────────────────────────────────────────────────────────

export type EntryPatch = {
  vendorIds?: string[]
  locked?: boolean
  closed?: boolean
  /** null limpa o override e volta ao padrão do ano. */
  vendorsCount?: number | null
}

export class EntryUpdateError extends Error {}

export async function updateEntryByDate(
  userId: string,
  year: number,
  date: string,
  patch: EntryPatch
): Promise<{ before: ScheduleEntry; after: ScheduleEntry }> {
  const client: PoolClient = await getPool().connect()
  try {
    await client.query('begin')

    const found = await client.query<EntryRow>(
      `select id, year, date, type, vendor_ids, closed, locked, note, vendors_count
         from escala_entries
        where user_id = $1 and year = $2 and date = $3
        for update`,
      [userId, year, date]
    )
    if (found.rows.length === 0) {
      throw new EntryUpdateError(`Não existe entrada em ${date} no cronograma de ${year}.`)
    }
    const before = rowToEntry(found.rows[0])

    // Entry travada só é alterada se o chamador pedir `locked` explicitamente.
    if (before.locked && patch.locked === undefined) {
      throw new EntryUpdateError(
        `A entrada de ${date} está travada. Envie locked=false para destravá-la antes de alterar.`
      )
    }

    let vendorIds = before.vendorIds
    if (patch.vendorIds !== undefined) {
      vendorIds = patch.vendorIds
      if (new Set(vendorIds).size !== vendorIds.length) {
        throw new EntryUpdateError('vendorIds contém vendedores repetidos.')
      }
      if (vendorIds.length > 0) {
        const owned = await client.query<{ id: string }>(
          'select id from escala_vendors where user_id = $1 and id = any($2::text[])',
          [userId, vendorIds]
        )
        const ownedIds = new Set(owned.rows.map((r) => r.id))
        const unknown = vendorIds.filter((id) => !ownedIds.has(id))
        if (unknown.length > 0) {
          throw new EntryUpdateError(`Vendedor(es) não encontrado(s) na sua conta: ${unknown.join(', ')}.`)
        }
      }
    }

    const closed = patch.closed ?? before.closed
    const locked = patch.locked ?? before.locked ?? false
    const vendorsCount = patch.vendorsCount === undefined ? before.vendorsCount ?? null : patch.vendorsCount

    const updated = await client.query<EntryRow>(
      `update escala_entries
          set vendor_ids = $3::text[], closed = $4, locked = $5, vendors_count = $6
        where id = $1 and user_id = $2
        returning id, year, date, type, vendor_ids, closed, locked, note, vendors_count`,
      [before.id, userId, vendorIds, closed, locked, vendorsCount]
    )

    await client.query('commit')
    return { before, after: rowToEntry(updated.rows[0]) }
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
