import { auth } from '@/lib/auth'

// RFC 9728: metadata do recurso protegido. O plugin mcp() responde esta URL dentro de
// auth.handler (hook onRequest); a rota só encaminha a requisição, já que o
// better-auth está montado em /api/auth e não enxerga a raiz do host sozinho.
export const dynamic = 'force-dynamic'

export const GET = (request: Request) => auth.handler(request)
export const HEAD = GET
