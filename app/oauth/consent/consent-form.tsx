'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'

const SCOPE_LABELS: Record<string, string> = {
  openid: 'Identificar a sua conta',
  profile: 'Ver o seu nome e foto',
  email: 'Ver o seu e-mail',
  offline_access: 'Continuar conectado sem pedir login de novo',
  'escala:read': 'Ler vendedores, cronograma, feriados e estatísticas',
  'escala:write': 'Alterar entradas do cronograma (vendedores, travas, dias fechados)',
}

export function ConsentForm({ clientName, scopes }: { clientName: string; scopes: string[] }) {
  const [pending, setPending] = useState<'accept' | 'deny' | null>(null)

  async function answer(accept: boolean) {
    setPending(accept ? 'accept' : 'deny')
    const { data, error } = await authClient.oauth2.consent({ accept })
    if (error || !data?.url) {
      toast.error(error?.message ?? 'Não foi possível concluir a autorização. Tente novamente.')
      setPending(null)
      return
    }
    // Volta ao cliente MCP (redirect_uri) com o código de autorização ou o erro access_denied.
    window.location.href = data.url
  }

  return (
    <div className="border rounded-xl p-6 space-y-6 bg-card">
      <div className="space-y-2 text-center">
        <h1 className="text-xl font-bold">Autorizar acesso</h1>
        <p className="text-sm text-muted-foreground">
          <strong className="text-foreground">{clientName}</strong> quer acessar a sua conta do Escala Loja.
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Este aplicativo poderá:</p>
        <ul className="text-sm space-y-1 list-disc pl-5">
          {scopes.map((scope) => (
            <li key={scope}>{SCOPE_LABELS[scope] ?? scope}</li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          O acesso é restrito aos seus dados. Você pode negar agora; não é possível ver nem alterar dados de
          outras contas.
        </p>
      </div>

      <div className="flex gap-3">
        <Button variant="outline" className="flex-1 min-h-[44px]" disabled={pending !== null} onClick={() => answer(false)}>
          {pending === 'deny' && <Loader2 className="h-4 w-4 animate-spin" />}
          Negar
        </Button>
        <Button className="flex-1 min-h-[44px]" disabled={pending !== null} onClick={() => answer(true)}>
          {pending === 'accept' && <Loader2 className="h-4 w-4 animate-spin" />}
          Autorizar
        </Button>
      </div>
    </div>
  )
}
