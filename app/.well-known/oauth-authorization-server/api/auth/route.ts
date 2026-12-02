import { auth } from '@/lib/auth'

// RFC 8414: o issuer é `${APP_URL}/api/auth`, então a metadata do servidor de autorização
// fica em /.well-known/oauth-authorization-server + path do issuer. O plugin responde
// esta URL dentro de auth.handler; a rota só encaminha.
export const dynamic = 'force-dynamic'

export const GET = (request: Request) => auth.handler(request)
export const HEAD = GET
