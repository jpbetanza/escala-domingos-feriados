import { NextResponse, type NextRequest } from 'next/server'
import { getSessionCookie } from 'better-auth/cookies'

// Gate de UX: só checa a EXISTÊNCIA do cookie de sessão (sem banco). A validação
// real é feita por requireSession() em toda Server Action e route handler.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Rotas públicas: login, handler de auth e healthcheck. Também passam a metadata OAuth
  // (/.well-known, pública por definição) e /api/mcp, que valida o bearer token por conta
  // própria e precisa responder 401 com WWW-Authenticate (não o 401 genérico abaixo).
  if (
    pathname.startsWith('/login') ||
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/.well-known/') ||
    pathname === '/api/mcp' ||
    pathname === '/api/health'
  ) {
    return NextResponse.next()
  }

  // Redireciona não autenticados para /login (API recebe 401 JSON, não redirect:
  // o cliente faz fetch() e um 307 para HTML quebraria o parse)
  if (!getSessionCookie(request)) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = '/login'
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
