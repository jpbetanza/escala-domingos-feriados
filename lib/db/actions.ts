'use server'

import { nanoid } from 'nanoid'
import type { PoolClient } from 'pg'
import { Vendor, Holiday, Schedule, ScheduleEntry, ManageableUser } from '@/types'
import { getPool } from './pool'
import { isAdmin, requireSession, scopedUserId, type AppSession } from './authz'

// Server Actions são endpoints POST públicos: cada uma começa com scopedUserId()
// (valida a sessão e o alvo) e TODA query abaixo filtra por user_id.
// Nomes e assinaturas são os do antigo módulo de dados; o primeiro argumento (userId)
// é o alvo pedido pelo cliente, só aceito se for o próprio usuário ou um admin.

const DEFAULT_VENDOR_NAMES = ['Matilde', 'Rivânia', 'Lúcia', 'Patrícia', 'Léo', 'André']

async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect()
  try {
    await client.query('begin')
    const result = await fn(client)
    await client.query('commit')
    return result
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

// Monta `set col = $n, ...` só com colunas da lista branca (nunca interpola chaves do cliente).
function buildSet(
  values: Record<string, unknown>,
  firstParam: number
): { sql: string; params: unknown[] } | null {
  const cols = Object.keys(values)
  if (cols.length === 0) return null
  return {
    sql: cols.map((c, i) => `${c} = $${firstParam + i}`).join(', '),
    params: cols.map((c) => values[c]),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap + leitura
// ─────────────────────────────────────────────────────────────────────────────

async function listManageableUsers(
  session: AppSession,
  admin: boolean
): Promise<ManageableUser[]> {
  const { rows } = admin
    ? await getPool().query<{ id: string; email: string; avatar_url: string | null }>(
        'select id, email, avatar_url from escala_users order by email'
      )
    : await getPool().query<{ id: string; email: string; avatar_url: string | null }>(
        'select id, email, avatar_url from escala_users where id = $1',
        [session.user.id]
      )
  const users = rows.map((r) => ({ userId: r.id, email: r.email, avatarUrl: r.avatar_url }))
  return users.some((u) => u.userId === session.user.id)
    ? users
    : [...users, { userId: session.user.id, email: session.user.email, avatarUrl: session.user.image ?? null }]
}

/** Sessão + usuários gerenciáveis + seed dos vendedores padrão (só do próprio usuário). */
export async function bootstrap(): Promise<{
  sessionUser: { id: string; email: string; avatarUrl: string | null }
  manageableUsers: ManageableUser[]
  isAdmin: boolean
}> {
  const session = await requireSession()
  const uid = session.user.id

  await inTransaction(async (client) => {
    // Serializa bootstraps concorrentes do mesmo usuário (evita seed duplicado).
    await client.query('select 1 from escala_users where id = $1 for update', [uid])
    await client.query(
      `insert into escala_vendors (id, user_id, name, active)
       select x.id, $1::uuid, x.name, true
       from unnest($2::text[], $3::text[]) as x(id, name)
       where not exists (select 1 from escala_vendors where user_id = $1::uuid)`,
      [uid, DEFAULT_VENDOR_NAMES.map(() => nanoid()), DEFAULT_VENDOR_NAMES]
    )
  })

  const admin = await isAdmin(session)
  return {
    sessionUser: { id: uid, email: session.user.email, avatarUrl: session.user.image ?? null },
    manageableUsers: await listManageableUsers(session, admin),
    isAdmin: admin,
  }
}

export async function fetchAllUserData(userId: string): Promise<{
  vendors: Vendor[]
  holidays: Record<number, Holiday[]>
  schedules: Record<number, Schedule>
}> {
  const uid = await scopedUserId(userId)
  const pool = getPool()

  const [vendorsRes, holidaysRes, schedulesRes, entriesRes] = await Promise.all([
    pool.query<{ id: string; name: string; active: boolean }>(
      'select id, name, active from escala_vendors where user_id = $1',
      [uid]
    ),
    pool.query<{ id: string; year: number; date: string; name: string; type: string | null }>(
      'select id, year, date, name, type from escala_holidays where user_id = $1',
      [uid]
    ),
    pool.query<{ year: number; vendors_per_day: number }>(
      'select year, vendors_per_day from escala_schedules where user_id = $1',
      [uid]
    ),
    pool.query<{
      id: string
      year: number
      date: string
      type: string
      vendor_ids: string[]
      closed: boolean
      locked: boolean | null
      note: string | null
      vendors_count: number | null
    }>(
      'select id, year, date, type, vendor_ids, closed, locked, note, vendors_count from escala_entries where user_id = $1',
      [uid]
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
      .map((e) => ({
        id: e.id,
        date: e.date,
        type: e.type as 'sunday' | 'holiday',
        vendorIds: e.vendor_ids,
        closed: e.closed,
        locked: e.locked ?? false,
        note: e.note ?? undefined,
        vendorsCount: e.vendors_count ?? undefined,
      } satisfies ScheduleEntry))
      .sort((a, b) => a.date.localeCompare(b.date))

    schedules[r.year] = {
      year: r.year,
      vendorsPerDay: r.vendors_per_day as 2 | 3,
      entries: yearEntries,
    }
  }

  return { vendors, holidays, schedules }
}

export async function fetchManageableUsers(): Promise<{
  users: ManageableUser[]
  isAdmin: boolean
}> {
  const session = await requireSession()
  const admin = await isAdmin(session)
  return { users: await listManageableUsers(session, admin), isAdmin: admin }
}

// ─────────────────────────────────────────────────────────────────────────────
// Vendors
// ─────────────────────────────────────────────────────────────────────────────

export async function dbAddVendor(userId: string, vendor: Vendor): Promise<void> {
  const uid = await scopedUserId(userId)
  await getPool().query(
    'insert into escala_vendors (id, user_id, name, active) values ($1, $2, $3, $4)',
    [vendor.id, uid, vendor.name, vendor.active]
  )
}

export async function dbUpdateVendor(
  userId: string,
  id: string,
  data: Partial<Omit<Vendor, 'id'>>
): Promise<void> {
  const uid = await scopedUserId(userId)
  const values: Record<string, unknown> = {}
  if (data.name !== undefined) values.name = data.name
  if (data.active !== undefined) values.active = data.active
  const set = buildSet(values, 3)
  if (!set) return
  await getPool().query(
    `update escala_vendors set ${set.sql} where id = $1 and user_id = $2`,
    [id, uid, ...set.params]
  )
}

export async function dbRemoveVendor(userId: string, id: string): Promise<void> {
  const uid = await scopedUserId(userId)
  await getPool().query('delete from escala_vendors where id = $1 and user_id = $2', [id, uid])
}

// ─────────────────────────────────────────────────────────────────────────────
// Holidays
// ─────────────────────────────────────────────────────────────────────────────

const INSERT_HOLIDAYS_SQL = `
  insert into escala_holidays (id, user_id, year, date, name, type)
  select x.id, $1::uuid, $2::int, x.date, x.name, coalesce(x.type, 'holiday')
  from jsonb_to_recordset($3::jsonb) as x(id text, date text, name text, type text)`

function holidaysJson(holidays: Holiday[]): string {
  return JSON.stringify(holidays.map((h) => ({ id: h.id, date: h.date, name: h.name, type: h.type })))
}

export async function dbAddHoliday(userId: string, year: number, holiday: Holiday): Promise<void> {
  const uid = await scopedUserId(userId)
  await getPool().query(INSERT_HOLIDAYS_SQL, [uid, year, holidaysJson([holiday])])
}

export async function dbAddHolidays(userId: string, year: number, holidays: Holiday[]): Promise<void> {
  if (holidays.length === 0) return
  const uid = await scopedUserId(userId)
  await getPool().query(INSERT_HOLIDAYS_SQL, [uid, year, holidaysJson(holidays)])
}

export async function dbUpdateHoliday(
  userId: string,
  id: string,
  data: Partial<Omit<Holiday, 'id'>>
): Promise<void> {
  const uid = await scopedUserId(userId)
  const values: Record<string, unknown> = {}
  if (data.date !== undefined) values.date = data.date
  if (data.name !== undefined) values.name = data.name
  if (data.type !== undefined) values.type = data.type
  const set = buildSet(values, 3)
  if (!set) return
  await getPool().query(
    `update escala_holidays set ${set.sql} where id = $1 and user_id = $2`,
    [id, uid, ...set.params]
  )
}

export async function dbRemoveHoliday(userId: string, id: string): Promise<void> {
  const uid = await scopedUserId(userId)
  await getPool().query('delete from escala_holidays where id = $1 and user_id = $2', [id, uid])
}

export async function dbSetHolidays(userId: string, year: number, holidays: Holiday[]): Promise<void> {
  const uid = await scopedUserId(userId)
  await inTransaction(async (client) => {
    // Remove só feriados (não datas especiais) do ano e insere os novos, atomicamente
    await client.query(
      "delete from escala_holidays where user_id = $1 and year = $2 and type = 'holiday'",
      [uid, year]
    )
    if (holidays.length > 0) {
      await client.query(INSERT_HOLIDAYS_SQL, [uid, year, holidaysJson(holidays)])
    }
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Schedules + Entries
// ─────────────────────────────────────────────────────────────────────────────

export async function dbSetSchedule(userId: string, year: number, schedule: Schedule): Promise<void> {
  const uid = await scopedUserId(userId)
  const entries = JSON.stringify(
    schedule.entries.map((e) => ({
      id: e.id,
      date: e.date,
      type: e.type,
      vendor_ids: e.vendorIds,
      closed: e.closed,
      locked: e.locked ?? false,
      note: e.note ?? null,
      vendors_count: e.vendorsCount ?? null,
    }))
  )

  await inTransaction(async (client) => {
    await client.query(
      `insert into escala_schedules (user_id, year, vendors_per_day, updated_at)
       values ($1, $2, $3, now())
       on conflict (user_id, year) do update
         set vendors_per_day = excluded.vendors_per_day, updated_at = now()`,
      [uid, year, schedule.vendorsPerDay]
    )
    // Apaga todas as entradas do ano e reinsere (semântica documentada no CLAUDE.md)
    await client.query('delete from escala_entries where user_id = $1 and year = $2', [uid, year])
    if (schedule.entries.length > 0) {
      await client.query(
        `insert into escala_entries
           (id, user_id, year, date, type, vendor_ids, closed, locked, note, vendors_count)
         select x.id, $1::uuid, $2::int, x.date, x.type, x.vendor_ids, x.closed, x.locked, x.note, x.vendors_count
         from jsonb_to_recordset($3::jsonb) as x(
           id text, date text, type text, vendor_ids text[],
           closed boolean, locked boolean, note text, vendors_count integer)`,
        [uid, year, entries]
      )
    }
  })
}

export async function dbUpdateEntry(
  userId: string,
  entryId: string,
  data: Partial<Omit<ScheduleEntry, 'id'>>
): Promise<void> {
  const uid = await scopedUserId(userId)
  const values: Record<string, unknown> = {}
  if (data.vendorIds !== undefined) values.vendor_ids = data.vendorIds
  if (data.closed !== undefined) values.closed = data.closed
  if (data.locked !== undefined) values.locked = data.locked
  if (data.note !== undefined) values.note = data.note ?? null
  if (data.type !== undefined) values.type = data.type
  if (data.date !== undefined) values.date = data.date
  // `vendorsCount: undefined` explícito limpa o override (a chave sobrevive à serialização)
  if ('vendorsCount' in data) values.vendors_count = data.vendorsCount ?? null
  const set = buildSet(values, 3)
  if (!set) return
  await getPool().query(
    `update escala_entries set ${set.sql} where id = $1 and user_id = $2`,
    [entryId, uid, ...set.params]
  )
}

export async function dbSetEntriesLocked(
  userId: string,
  entryIds: string[],
  locked: boolean
): Promise<void> {
  if (entryIds.length === 0) return
  const uid = await scopedUserId(userId)
  await getPool().query(
    'update escala_entries set locked = $3 where id = any($1::text[]) and user_id = $2',
    [entryIds, uid, locked]
  )
}

export async function dbClearUnlockedVendors(userId: string, year: number): Promise<void> {
  const uid = await scopedUserId(userId)
  await getPool().query(
    "update escala_entries set vendor_ids = '{}' where user_id = $1 and year = $2 and locked = false",
    [uid, year]
  )
}

export async function dbRemoveSchedule(userId: string, year: number): Promise<void> {
  const uid = await scopedUserId(userId)
  await inTransaction(async (client) => {
    await client.query('delete from escala_schedules where user_id = $1 and year = $2', [uid, year])
    await client.query('delete from escala_entries where user_id = $1 and year = $2', [uid, year])
  })
}
