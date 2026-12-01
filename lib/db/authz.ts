import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { getPool } from './pool'

// Sem RLS: toda query de dados recebe o user_id exclusivamente de scopedUserId().
// Este módulo só pode ser importado por código server (actions, route handlers).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type AppSession = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>

/** Sessão válida (verificada no banco) ou null. Para route handlers. */
export async function getSessionOrNull(): Promise<AppSession | null> {
  return auth.api.getSession({ headers: await headers() })
}

/** Sessão válida ou redirect para /login. Para Server Actions. */
export async function requireSession(): Promise<AppSession> {
  const session = await getSessionOrNull()
  if (!session) redirect('/login')
  return session
}

/** Admin = e-mail verificado presente na allowlist `escala_admins`. */
export async function isAdmin(session: AppSession): Promise<boolean> {
  if (!session.user.emailVerified) return false
  const { rowCount } = await getPool().query('select 1 from escala_admins where email = lower($1)', [
    session.user.email,
  ])
  return (rowCount ?? 0) > 0
}

/**
 * user_id sobre o qual a operação age: o da sessão, ou o alvo pedido pelo cliente
 * somente se o usuário da sessão for admin. Nunca confiar em targetUserId cru.
 */
export async function scopedUserId(targetUserId?: string | null): Promise<string> {
  const session = await requireSession()
  if (!targetUserId || targetUserId === session.user.id) return session.user.id
  if (!UUID_RE.test(targetUserId) || !(await isAdmin(session))) {
    throw new Error('Acesso negado')
  }
  return targetUserId
}
