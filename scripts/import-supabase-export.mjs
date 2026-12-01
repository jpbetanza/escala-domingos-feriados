#!/usr/bin/env node
// Importa o export JSON do Supabase (escala_* + auth.users) para o Postgres local.
// Uso: node import-supabase-export.mjs <export.json>
// Env: DATABASE_URL
//
// Mapeamento: usuário antigo (uuid do Supabase) -> novo uuid em escala_users, casado por email.
// Nenhuma linha é importada sem usuário correspondente (órfã = erro, não aviso).

import { readFileSync } from 'node:fs'
import pg from 'pg'

const file = process.argv[2]
if (!file) {
  console.error('uso: node import-supabase-export.mjs <export.json>')
  process.exit(1)
}
if (!process.env.DATABASE_URL) {
  console.error('falta DATABASE_URL')
  process.exit(1)
}

const dump = JSON.parse(readFileSync(file, 'utf8'))
const users = dump.auth_users?.linhas ?? []
const profiles = new Map((dump.escala_user_profiles?.linhas ?? []).map((p) => [p.user_id, p]))

if (!users.length) {
  console.error('export sem auth_users — nada a mapear')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

async function main() {
  const client = await pool.connect()
  try {
    await client.query('begin')

    // 1) usuários: casa por email (case-insensitive) e preserva avatar/nome
    const idMap = new Map() // supabase uuid -> novo uuid
    for (const u of users) {
      const p = profiles.get(u.id) ?? {}
      const { rows } = await client.query(
        `insert into escala_users (email, name, avatar_url, email_verified)
         values (lower($1), $2, $3, true)
         on conflict (lower(email)) do update set name = excluded.name, avatar_url = coalesce(excluded.avatar_url, escala_users.avatar_url), updated_at = now()
         returning id`,
        [u.email, u.nome ?? p.email ?? '', p.avatar_url ?? null],
      )
      idMap.set(u.id, rows[0].id)
      console.log(`user ${u.email} -> ${rows[0].id}`)
    }

    // 2) tabelas de dados, remapeando user_id
    const plan = [
      ['escala_admins', ['email'], 'email'],
      ['escala_vendors', ['id', 'user_id', 'name', 'active'], 'user_id'],
      ['escala_holidays', ['id', 'user_id', 'year', 'date', 'name', 'type'], 'user_id'],
      ['escala_schedules', ['user_id', 'year', 'vendors_per_day'], 'user_id'],
      ['escala_entries', ['id', 'user_id', 'year', 'date', 'type', 'vendor_ids', 'closed', 'locked', 'note', 'vendors_count'], 'user_id'],
    ]

    const counts = {}
    for (const [table, cols, userCol] of plan) {
      const rows = dump[table]?.linhas ?? []
      let inserted = 0
      for (const row of rows) {
        const values = cols.map((c) => {
          if (c === 'user_id') {
            const mapped = idMap.get(row[c])
            if (!mapped) throw new Error(`${table}: user_id ${row[c]} sem correspondência`)
            return mapped
          }
          return row[c] ?? null
        })
        const placeholders = values.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(
          `insert into ${table} (${cols.join(', ')}) values (${placeholders}) on conflict do nothing`,
          values,
        )
        inserted += 1
      }
      counts[table] = { origem: rows.length, inseridas: inserted }
    }

    // 3) verificação: contagens do banco vs origem
    console.log('\n=== verificação ===')
    let ok = true
    for (const [table] of plan) {
      const { rows } = await client.query(`select count(*)::int as n from ${table}`)
      const origem = counts[table].origem
      const igual = rows[0].n === origem
      if (table !== 'escala_admins' && !igual) ok = false
      console.log(`${table.padEnd(20)} origem=${String(origem).padEnd(4)} banco=${String(rows[0].n).padEnd(4)} ${igual ? 'ok' : 'DIVERGE'}`)
    }

    // 4) órfãos (FK quebrada não deveria existir, mas confere de qualquer forma)
    for (const table of ['escala_vendors', 'escala_holidays', 'escala_schedules', 'escala_entries']) {
      const { rows } = await client.query(
        `select count(*)::int as n from ${table} t left join escala_users u on u.id = t.user_id where u.id is null`,
      )
      if (rows[0].n > 0) {
        ok = false
        console.log(`ORFÃOS em ${table}: ${rows[0].n}`)
      }
    }
    const subs = await client.query('select count(*)::int as n from escala_users where google_sub is not null')

    await client.query(ok ? 'commit' : 'rollback')
    console.log(`\n${ok ? 'COMMIT' : 'ROLLBACK — verificação falhou'} | usuários com google_sub preenchido: ${subs.rows[0].n} (esperado 0 antes do primeiro login)`)
    process.exitCode = ok ? 0 : 2
  } catch (err) {
    await client.query('rollback')
    console.error('erro, rollback:', err.message)
    process.exitCode = 1
  } finally {
    client.release()
    await pool.end()
  }
}

main()
