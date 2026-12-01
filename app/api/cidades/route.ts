import { NextRequest, NextResponse } from 'next/server'
import { getSessionOrNull } from '@/lib/db/authz'

export async function GET(req: NextRequest) {
  // O proxy só olha a existência do cookie; aqui a sessão é validada de verdade.
  if (!(await getSessionOrNull())) return NextResponse.json([], { status: 401 })

  const estado = req.nextUrl.searchParams.get('estado')
  if (!estado) return NextResponse.json([], { status: 400 })
  const res = await fetch(
    `https://servicodados.ibge.gov.br/api/v1/localidades/estados/${estado}/municipios?orderBy=nome`,
    { next: { revalidate: 86400 } }
  )
  const data: { id: number; nome: string }[] = await res.json()
  const cities = data.map((m) => ({ id: m.id, nome: m.nome }))
  return NextResponse.json(cities)
}
