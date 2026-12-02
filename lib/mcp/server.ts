import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE } from '@/lib/auth'
import { EntryUpdateError, getUserEmail, isAdminUser, loadUserData, updateEntryByDate } from '@/lib/db/user-data'
import { computeStats } from '@/lib/scheduler'
import type { ScheduleEntry, Vendor } from '@/types'

// Servidor MCP de uma única requisição (stateless). O `userId` vem do `sub` do token
// validado por requireMcpAuth — nenhuma tool aceita user id como argumento.

const yearSchema = z.number().int().min(2000).max(2100).describe('Ano do cronograma, ex.: 2026')

function json(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Executa a tool com mensagens de erro em pt-BR; nunca devolve stack trace. */
async function guarded(scopes: Set<string>, scope: string, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  if (!scopes.has(scope)) {
    return fail(`Esta ferramenta exige o scope "${scope}". Reautorize o cliente MCP concedendo esse acesso.`)
  }
  try {
    return await run()
  } catch (err) {
    if (err instanceof EntryUpdateError) return fail(err.message)
    console.error('[mcp] falha na tool:', err instanceof Error ? err.message : 'erro desconhecido')
    return fail('Erro interno ao acessar os dados da escala. Tente novamente em instantes.')
  }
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
      description: 'Mostra a conta autenticada: e-mail, se é administrador e os anos que já têm escala.',
      annotations: { readOnlyHint: true },
    },
    () =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const [email, admin, data] = await Promise.all([getUserEmail(userId), isAdminUser(userId), loadUserData(userId)])
        return json({
          email,
          isAdmin: admin,
          anosComEscala: Object.keys(data.schedules).map(Number).sort((a, b) => a - b),
        })
      })
  )

  server.registerTool(
    'listar_vendedores',
    {
      description: 'Lista os vendedores da conta (id, nome, ativo).',
      annotations: { readOnlyHint: true },
    },
    () =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const { vendors } = await loadUserData(userId)
        return json(vendors.map((v) => ({ id: v.id, nome: v.name, ativo: v.active })))
      })
  )

  server.registerTool(
    'ver_cronograma',
    {
      description:
        'Mostra o cronograma de um ano: vendedores por dia padrão, cada entrada (data, tipo, vendedores por nome, ' +
        'travada, fechada, override de vendedores) e os pontos por vendedor. Somente leitura: a GERAÇÃO do ' +
        'cronograma é feita na interface do app e não está disponível por aqui.',
      inputSchema: { ano: yearSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const { vendors, schedules } = await loadUserData(userId)
        const schedule = schedules[ano]
        if (!schedule) return fail(`Não há cronograma para ${ano}. A geração é feita na interface do app.`)
        const nameOf = vendorNames(vendors)
        return json({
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
      inputSchema: { ano: yearSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const { holidays } = await loadUserData(userId)
        const list = [...(holidays[ano] ?? [])].sort((a, b) => a.date.localeCompare(b.date))
        return json(
          list.map((h) => ({ data: h.date, nome: h.name, tipo: h.type === 'special' ? 'data especial' : 'feriado' }))
        )
      })
  )

  server.registerTool(
    'estatisticas',
    {
      description:
        'Estatísticas de carga por vendedor em um ano. Pontuação: domingo = 1 ponto, feriado = 2 pontos ' +
        '(datas fechadas não contam).',
      inputSchema: { ano: yearSchema },
      annotations: { readOnlyHint: true },
    },
    ({ ano }) =>
      guarded(scopes, MCP_SCOPE_READ, async () => {
        const { vendors, schedules } = await loadUserData(userId)
        const schedule = schedules[ano]
        if (!schedule) return fail(`Não há cronograma para ${ano}.`)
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
        'explicitamente. Devolve o estado antes e depois.',
      inputSchema: {
        ano: yearSchema,
        data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD').describe('Data da entrada, AAAA-MM-DD'),
        vendorIds: z.array(z.string().min(1).max(64)).max(10).optional().describe('Ids dos vendedores do dia'),
        locked: z.boolean().optional(),
        closed: z.boolean().optional(),
        vendorsCount: z.number().int().min(1).max(10).nullable().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ ano, data, vendorIds, locked, closed, vendorsCount }) =>
      guarded(scopes, MCP_SCOPE_WRITE, async () => {
        if (vendorIds === undefined && locked === undefined && closed === undefined && vendorsCount === undefined) {
          return fail('Nada a alterar: envie ao menos um de vendorIds, locked, closed ou vendorsCount.')
        }
        const { before, after } = await updateEntryByDate(userId, ano, data, { vendorIds, locked, closed, vendorsCount })
        const { vendors } = await loadUserData(userId)
        const nameOf = vendorNames(vendors)
        return json({ antes: describeEntry(before, nameOf), depois: describeEntry(after, nameOf) })
      })
  )

  return server
}
