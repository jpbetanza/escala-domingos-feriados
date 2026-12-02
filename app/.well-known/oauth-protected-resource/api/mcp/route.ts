import { auth } from '@/lib/auth'

// Variante com o path do recurso (RFC 9728 §3.1): /.well-known/oauth-protected-resource/api/mcp
export const dynamic = 'force-dynamic'

export const GET = (request: Request) => auth.handler(request)
export const HEAD = GET
