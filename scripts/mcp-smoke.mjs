// Smoke test do servidor MCP/OAuth. Uso: node scripts/mcp-smoke.mjs [baseUrl]
// Padrão: http://localhost:3000 (ou MCP_BASE_URL). Não emite token: o fluxo completo
// exige navegador (login Google + consentimento). Sai com código 1 na primeira falha.

const base = (process.argv[2] ?? process.env.MCP_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '')

let failed = false

function ok(message) {
  console.log(`  ok   ${message}`)
}

function fail(message, detail) {
  failed = true
  console.log(`  FAIL ${message}`)
  if (detail !== undefined) console.log(`       ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

function check(condition, message, detail) {
  if (condition) ok(message)
  else fail(message, detail)
  return condition
}

async function getJson(path) {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } })
  const text = await res.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    // corpo não-JSON: tratado pelos checks
  }
  return { res, body, text }
}

async function main() {
  console.log(`Smoke MCP em ${base}\n`)

  console.log('1. POST /api/mcp sem token')
  const unauth = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  const challenge = unauth.headers.get('www-authenticate') ?? ''
  check(unauth.status === 401, 'status 401', `recebido ${unauth.status}`)
  check(challenge.includes('resource_metadata'), 'WWW-Authenticate contém resource_metadata', challenge || '(header ausente)')
  if (challenge) console.log(`       ${challenge}`)

  console.log('\n2. /.well-known/oauth-protected-resource')
  const prm = await getJson('/.well-known/oauth-protected-resource')
  check(prm.res.status === 200, 'status 200', `recebido ${prm.res.status}`)
  check(typeof prm.body?.resource === 'string', 'campo resource', prm.text.slice(0, 200))
  check(
    Array.isArray(prm.body?.authorization_servers) && prm.body.authorization_servers.length > 0,
    'campo authorization_servers',
    prm.body
  )
  if (prm.body?.resource) console.log(`       resource = ${prm.body.resource}`)

  console.log('\n3. Metadata do servidor de autorização')
  const issuer = prm.body?.authorization_servers?.[0]
  let asPath = '/.well-known/oauth-authorization-server'
  if (issuer) {
    const issuerPath = new URL(issuer).pathname.replace(/\/$/, '')
    asPath = `/.well-known/oauth-authorization-server${issuerPath}`
  }
  const asMeta = await getJson(asPath)
  console.log(`       GET ${asPath}`)
  check(asMeta.res.status === 200, 'status 200', `recebido ${asMeta.res.status}`)
  for (const field of ['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    check(typeof asMeta.body?.[field] === 'string', field, asMeta.body?.[field])
  }
  check(
    JSON.stringify(asMeta.body?.code_challenge_methods_supported) === JSON.stringify(['S256']),
    'code_challenge_methods_supported = ["S256"]',
    asMeta.body?.code_challenge_methods_supported
  )

  console.log('\n4. Dynamic Client Registration')
  const registrationEndpoint = asMeta.body?.registration_endpoint
  if (!registrationEndpoint) {
    fail('sem registration_endpoint para testar')
  } else {
    const reg = await fetch(registrationEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'escala-mcp-smoke',
        // Cliente nativo com redirect em loopback (é o que Claude Desktop/Cursor/Hermes usam).
        application_type: 'native',
        redirect_uris: ['http://127.0.0.1:8976/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    const text = await reg.text()
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      // tratado abaixo
    }
    check(reg.status === 200 || reg.status === 201, `status ${reg.status}`, text.slice(0, 300))
    if (check(typeof body?.client_id === 'string', 'client_id emitido', text.slice(0, 300))) {
      console.log(`       client_id = ${body.client_id}`)
    }
  }
  console.log('\n   (fluxo authorize/token exige navegador: não testado aqui)')
}

main()
  .catch((err) => {
    fail('erro inesperado', err instanceof Error ? err.message : String(err))
  })
  .finally(() => {
    console.log(failed ? '\nRESULTADO: FALHA' : '\nRESULTADO: OK')
    process.exit(failed ? 1 : 0)
  })
