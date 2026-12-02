// Rate limit em memória por usuário (janela fixa). Vale por instância do servidor;
// o app roda em um único container, então não há estado compartilhado a manter.

const WINDOW_MS = 60_000
export const MCP_RATE_LIMIT = 60

type Bucket = { count: number; resetAt: number }

const globalForBuckets = globalThis as unknown as { __escalaMcpBuckets?: Map<string, Bucket> }

function buckets(): Map<string, Bucket> {
  if (!globalForBuckets.__escalaMcpBuckets) globalForBuckets.__escalaMcpBuckets = new Map()
  return globalForBuckets.__escalaMcpBuckets
}

/** Registra uma requisição; devolve os segundos até liberar se o limite estourou, ou null. */
export function consumeRateLimit(userId: string, now = Date.now()): number | null {
  const map = buckets()

  // Poda baldes vencidos para o mapa não crescer sem limite.
  if (map.size > 1000) {
    for (const [key, bucket] of map) if (bucket.resetAt <= now) map.delete(key)
  }

  const current = map.get(userId)
  if (!current || current.resetAt <= now) {
    map.set(userId, { count: 1, resetAt: now + WINDOW_MS })
    return null
  }
  if (current.count >= MCP_RATE_LIMIT) return Math.max(1, Math.ceil((current.resetAt - now) / 1000))
  current.count++
  return null
}
