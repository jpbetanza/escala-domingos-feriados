import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import { getSessionOrNull } from '@/lib/db/authz'
import { ConsentForm } from './consent-form'

// Página de consentimento do OAuth/MCP: o plugin redireciona para cá (consentPage)
// com a query assinada (client_id, scope, exp, sig, ...).
export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>

function toQueryString(params: SearchParams): string {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) qs.append(key, v)
  }
  return qs.toString()
}

export default async function ConsentPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams

  // Sem sessão: vai para o login preservando a query assinada (o login retoma o /authorize).
  if (!(await getSessionOrNull())) redirect(`/login?${toQueryString(params)}`)

  const clientId = typeof params.client_id === 'string' ? params.client_id : null
  const scopeParam = typeof params.scope === 'string' ? params.scope : ''
  const scopes = scopeParam.split(' ').filter(Boolean)

  let clientName = 'Aplicativo desconhecido'
  if (clientId) {
    try {
      const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: await headers() })
      if (client?.client_name) clientName = client.client_name
    } catch {
      // Cliente não encontrado/desativado: mantém o nome genérico; o /consent recusa de qualquer forma.
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="w-full max-w-md mx-auto p-6">
        <ConsentForm clientName={clientName} scopes={scopes} />
      </div>
    </div>
  )
}
