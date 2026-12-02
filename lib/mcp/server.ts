import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE } from '@/lib/auth'
import {
  EntryUpdateError,
  findUserByEmail,
  getUserEmail,
  isAdminUser,
  loadUserData,
  updateEntryByDate,
} from '@/lib/db/user-data'
import { computeStats } from '@/lib/scheduler'
import type { ScheduleEntry, Vendor } from '@/types'

// Servidor MCP de uma única requisição (stateless). O `userId` vem do `sub` do token
// validado por requireMcpAuth — a conta alvo NUNCA vem de um id cru: só de `usuarioAlvo`
// (e-mail), e apenas quando quem chama é administrador.

const yearSchema = z.number().int().min(2000).max(2100).describe('Ano do cronograma, ex.: 2026')

const usuarioAlvoSchema = z
  .string()
  .email()
  .optional()
  .describe(
    'E-mail de outro usuário para operar na conta dele. Exige que quem chama seja administrador. ' +
      'Sem este campo, a tool opera na própria conta.'
  )

function json(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Erro de autorização/resolução da conta alvo (mensagem já pronta pro usuário). */
class TargetError extends Error {}

/** Executa a tool com mensagens de erro em pt-BR; nunca devolve stack trace. */
async function guarded(scopes: Set<string>, scope: string, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  if (!scopes.has(scope)) {
    return fail(
      `Esta ferramenta exige o scope "${scope}", que este token não tem. ` +
        `Remova o conector MCP e conecte de novo, aceitando as permissões de leitura e de escrita.`
    )
  }
  try {
    return await run()
  } catch (err) {
    if (err instanceof EntryUpdateError || err instanceof TargetError) return fail(err.message)
    console.error('[mcp] falha na tool:', err instanceof Error ? err.message : 'erro desconhecido')
    return fail('Erro interno ao acessar os dados da escala. Tente novamente em instantes.')
  }
}

/**
 * Resolve em qual conta a tool vai operar.
 * - sem `usuarioAlvo`: a própria conta do token.
 * - com `usuarioAlvo`: só admin, casando por e-mail; devolve também quem pediu (auditoria).
 */
async function resolveAlvo(sessionUserId: string, usuarioAlvo?: string) {
  const solicitante = await getUserEmail(sessionUserId)
  if (!usuarioAlvo) {
    return { userId: sessionUserId, email: solicitante ?? '(desconhecido)', adminAlheio: false, solicitante }
  }
  if (!(await isAdminUser(sessionUserId))) {
    throw new TargetError(
      'Apenas administradores podem informar "usuarioAlvo". Sem esse campo a ferramenta opera na sua própria conta.'
    )
  }
  const alvo = await findUserByEmail(usuarioAlvo)
  if (!alvo) {
    throw new TargetError(`Não encontrei nenhum usuário com o e-mail ${usuarioAlvo}.`)
  }
  return {
    userId: alvo.id,
    email: alvo.email,
    adminAlheio: alvo.id !== sessionUserId,
    solicitante,
  }
}

/** Cabeçalho de auditoria incluído nas respostas quando um admin opera outra conta. */
function contaInfo(alvo: Awaited<ReturnType<typeof resolveAlvo>>) {
  if (!alvo.adminAlheio) return { conta: alvo.email }
  return { conta: alvo.email, operandoComoAdmin: true, solicitadoPor: alvo.solicitante }
}

function vendorNames(vendors: Vendor[]): (id: string) => string {
  const byId = new Map(vendors.map((v) => [v.id, v.name]))
  return (id) => byId.get(id) ?? '(vendedor removido)'
}

function describeEntry(entry: ScheduleEntry, nameOf: (id: string) => string) {
  return {
    data: entry.date,
    tipo: entry.type === 'holiday' ? 'feriado' : 'domingo',
    vendedores: entry.vendorIds.map((id) => ({ id, nome: nameOf(id) })),
    locked: entry.locked ?? false,
    closed: entry.closed,
    vendorsCount: entry.vendorsCount ?? null,
    observacao: entry.note ?? null,
  }
}

export function createEscalaMcpServer(userId: string, grantedScopes: string[]): McpServer {
  const scopes = new Set(grantedScopes)
  const server = new McpServer({ name: 'escala-loja', version: '1.0.0' })

  server.registerTool(
    'quem_sou_eu',
    {
      description:
        'Mostra a conta autenticada: e-mail, se é administrador e os anos que já têm escala. ' +
        'Com "usuarioAlvo" (admin), mostra também os dados daquela conta.',
      inputSchema: { usuarioAlvo: usuarioAlvoSchema },
      annotations: { readOnlyHint: true },
    },
    ({ usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const [admin, data] = await Promise.all([isAdminUser(userId), loadUserData(alvo.userId)])
        const anos = Object.keys(data.schedules)
          .map(Number)
          .sort((a, b) => a - b)
        return json({
          email: alvo.email,
          isAdmin: admin,
          anosComEscala: anos,
          ...(alvo.adminAlheio ? { operandoComoAdmin: true, solicitadoPor: alvo.solicitante } : {}),
        })
      })
  )

  server.registerTool(
    'listar_vendedores',
    {
      description: 'Lista os vendedores da conta (id, nome, ativo).',
      inputSchema: { usuarioAlvo: usuarioAlvoSchema },
      annotations: { readOnlyHint: true },
    },
    ({ usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const { vendors } = await loadUserData(alvo.userId)
        return json({
          ...contaInfo(alvo),
          vendedores: vendors.map((v) => ({ id: v.id, nome: v.name, ativo: v.active })),
        })
      })
  )

  server.registerTool(
    'ver_cronograma',
    {
      description:
        'Mostra o cronograma de um ano: vendedores por dia padrão, cada entrada (data, tipo, vendedores por nome, ' +
        'travada, fechada, override de vendedores) e os pontos por vendedor. Somente leitura: a GERAÇÃO do ' +
        'cronograma é feita na interface do app e não está disponível por aqui.',
      inputSchema: { ano: yearSchema, usuarioAlvo: usuarioAlvoSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano, usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const { vendors, schedules } = await loadUserData(alvo.userId)
        const schedule = schedules[ano]
        if (!schedule) return fail(`Não há cronograma para ${ano} na conta ${alvo.email}. A geração é feita na interface do app.`)
        const nameOf = vendorNames(vendors)
        return json({
          ...contaInfo(alvo),
          ano,
          vendorsPerDay: schedule.vendorsPerDay,
          entradas: schedule.entries.map((e) => describeEntry(e, nameOf)),
          pontosPorVendedor: computeStats(schedule).map((s) => ({
            vendedor: nameOf(s.vendorId),
            pontos: s.totalPoints,
          })),
        })
      })
  )

  server.registerTool(
    'ver_feriados',
    {
      description: 'Lista os feriados e datas especiais cadastrados para um ano.',
      inputSchema: { ano: yearSchema, usuarioAlvo: usuarioAlvoSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano, usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const { holidays } = await loadUserData(alvo.userId)
        const list = [...(holidays[ano] ?? [])].sort((a, b) => a.date.localeCompare(b.date))
        return json({
          ...contaInfo(alvo),
          ano,
          feriados: list.map((h) => ({
            data: h.date,
            nome: h.name,
            tipo: h.type === 'special' ? 'data especial' : 'feriado',
          })),
        })
      })
  )

  server.registerTool(
    'estatisticas',
    {
      description:
        'Estatísticas de carga por vendedor em um ano. Pontuação: domingo = 1 ponto, feriado = 2 pontos ' +
        '(datas fechadas não contam).',
      inputSchema: { ano: yearSchema, usuarioAlvo: usuarioAlvoSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano, usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const { vendors, schedules } = await loadUserData(alvo.userId)
        const schedule = schedules[ano]
        if (!schedule) return fail(`Não há cronograma para ${ano} na conta ${alvo.email}.`)
        const byVendor = new Map(computeStats(schedule).map((s) => [s.vendorId, s]))
        const nameOf = vendorNames(vendors)
        const ids = new Set([...vendors.filter((v) => v.active).map((v) => v.id), ...byVendor.keys()])
        const porVendedor = [...ids].map((id) => {
          const s = byVendor.get(id)
          return {
            id,
            nome: nameOf(id),
            domingos: s?.sundayCount ?? 0,
            feriados: s?.holidayCount ?? 0,
            pontos: s?.totalPoints ?? 0,
          }
        })
        return json({
          ...contaInfo(alvo),
          ano,
          porVendedor: porVendedor.sort((a, b) => b.pontos - a.pontos),
          totais: {
            domingos: porVendedor.reduce((acc, v) => acc + v.domingos, 0),
            feriados: porVendedor.reduce((acc, v) => acc + v.feriados, 0),
            pontos: porVendedor.reduce((acc, v) => acc + v.pontos, 0),
          },
        })
      })
  )

  server.registerTool(
    'atualizar_entry',
    {
      description:
        'ALTERA uma entrada do cronograma (identificada por ano + data). Pode trocar os vendedores (vendorIds, ids ' +
        'de listar_vendedores), travar/destravar (locked), fechar/abrir o dia (closed) ou definir quantos vendedores ' +
        'naquele dia (vendorsCount; null volta ao padrão do ano). Entrada travada só é alterada se locked for enviado ' +
        'explicitamente. Com "usuarioAlvo" (admin), edita a conta indicada. Devolve o estado antes e depois.',
      inputSchema: {
        ano: yearSchema,
        data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD').describe('Data da entrada, AAAA-MM-DD'),
        vendorIds: z.array(z.string().min(1).max(64)).max(10).optional().describe('Ids dos vendedores do dia'),
        locked: z.boolean().optional(),
        closed: z.boolean().optional(),
        vendorsCount: z.number().int().min(1).max(10).nullable().optional(),
        usuarioAlvo: usuarioAlvoSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ ano, data, vendorIds, locked, closed, vendorsCount, usuarioAlvo }) =>
      guarded(scopes, MCP_SCOPE_WRITE, async () => {
        if (vendorIds === undefined && locked === undefined && closed === undefined && vendorsCount === undefined) {
          return fail('Nada a alterar: envie ao menos um de vendorIds, locked, closed ou vendorsCount.')
        }
        const alvo = await resolveAlvo(userId, usuarioAlvo)
        const { before, after } = await updateEntryByDate(alvo.userId, ano, data, {
          vendorIds,
          locked,
          closed,
          vendorsCount,
        })
        const { vendors } = await loadUserData(alvo.userId)
        const nameOf = vendorNames(vendors)
        return json({
          ...contaInfo(alvo),
          ...(alvo.adminAlheio ? { alteradoPor: alvo.solicitante } : {}),
          antes: describeEntry(before, nameOf),
          depois: describeEntry(after, nameOf),
        })
      })
  )

  return server
}
