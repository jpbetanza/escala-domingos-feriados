import { requireMcpAuth } from '@better-auth/mcp'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { auth, MCP_RESOURCE, MCP_SCOPE_READ, MCP_SCOPE_WRITE } from '@/lib/auth'
import { createEscalaMcpServer } from '@/lib/mcp/server'
import { consumeRateLimit } from '@/lib/mcp/rate-limit'

// Servidor MCP remoto (Streamable HTTP, stateless): uma instância de McpServer +
// transport por requisição. O usuário é SEMPRE o `sub` do token já validado
// (assinatura, issuer, audience, expiração) por requireMcpAuth.

export const dynamic = 'force-dynamic'

function jsonRpcError(status: number, message: string, headers?: HeadersInit): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

const handler = requireMcpAuth(
  auth,
  async (request, claims) => {
    const userId = typeof claims.sub === 'string' ? claims.sub : null
    if (!userId) return jsonRpcError(401, 'Token sem identificação de usuário.')

    const retryAfter = consumeRateLimit(userId)
    if (retryAfter !== null) {
      return jsonRpcError(429, 'Limite de 60 requisições por minuto excedido. Tente novamente em instantes.', {
        'Retry-After': String(retryAfter),
      })
    }

    const grantedScopes = typeof claims.scope === 'string' ? claims.scope.split(' ') : []
    const server = createEscalaMcpServer(userId, grantedScopes)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
      return await transport.handleRequest(request)
    } finally {
      // Resposta JSON já foi montada; libera a instância desta requisição.
      await server.close().catch(() => {})
    }
  },
  {
    resource: MCP_RESOURCE,
    requiredScopes: [MCP_SCOPE_READ],
    // O 401 anuncia TODOS os scopes que as tools podem usar. O cliente MCP segue esse
    // anuncio ao pedir autorizacao: anunciar so "read" fazia o token nascer sem escrita
    // e toda chamada a atualizar_entry falhava com "exige o scope escala:write".
    challengeScopes: [MCP_SCOPE_READ, MCP_SCOPE_WRITE],
  }
)

export const POST = handler

// Stateless: não há stream SSE (GET) nem sessão para encerrar (DELETE). O transporte
// exige POST, então respondemos 405 depois de validar o token.
const methodNotAllowed = requireMcpAuth(
  auth,
  () => jsonRpcError(405, 'Método não permitido. Use POST.', { Allow: 'POST' }),
  {
    resource: MCP_RESOURCE,
    requiredScopes: [MCP_SCOPE_READ],
    // O 401 anuncia TODOS os scopes que as tools podem usar. O cliente MCP segue esse
    // anuncio ao pedir autorizacao: anunciar so "read" fazia o token nascer sem escrita
    // e toda chamada a atualizar_entry falhava com "exige o scope escala:write".
    challengeScopes: [MCP_SCOPE_READ, MCP_SCOPE_WRITE],
  }
)

export const GET = methodNotAllowed
export const DELETE = methodNotAllowed
