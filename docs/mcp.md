# Servidor MCP do Escala Loja

O app é um servidor MCP remoto (Streamable HTTP, stateless) protegido por OAuth 2.1. O cliente MCP
autentica com a conta Google do usuário e opera **somente os dados dele**.

- **URL do servidor:** `https://escala.aotomatika.com.br/api/mcp`
- **Autorização:** `@better-auth/mcp` (o app é *authorization server* e *protected resource*). Issuer:
  `https://escala.aotomatika.com.br/api/auth`.
- **Registro de cliente:** dinâmico (RFC 7591), sem sessão. PKCE S256 obrigatório.
- **Consentimento:** página própria em `/oauth/consent` (nome do cliente + scopes, Autorizar/Negar).
  Sem sessão, vai para `/login` preservando a query assinada e retoma o fluxo depois do login.

## Configuração do cliente

Claude Desktop / Hermes / Cursor:

```json
{
  "mcpServers": {
    "escala": {
      "url": "https://escala.aotomatika.com.br/api/mcp",
      "transport": "http"
    }
  }
}
```

Na primeira conexão o cliente descobre o OAuth sozinho (`401` + `WWW-Authenticate: resource_metadata`),
registra-se, abre o navegador para login Google + consentimento e guarda o token.

> **O cliente precisa enviar o resource indicator (RFC 8707)** — `resource=https://escala.aotomatika.com.br/api/mcp`
> nas chamadas de `authorize` e `token`. É o que coloca `aud` no access token; sem ele o `/api/mcp`
> responde `401 invalid access token` (comportamento correto: o servidor só aceita token emitido para ele).
> Clientes MCP que seguem a spec (Claude Desktop, Hermes) já fazem isso.

## Scopes

| Scope | Concede |
| --- | --- |
| `escala:read` | Ler vendedores, cronograma, feriados e estatísticas. **Obrigatório** para qualquer chamada. |
| `escala:write` | Alterar entradas do cronograma (`atualizar_entry`). |
| `openid`, `profile`, `email`, `offline_access` | Identidade e refresh token. |

## Tools

| Tool | Scope | O que faz |
| --- | --- | --- |
| `quem_sou_eu` | `escala:read` | E-mail, isAdmin, anos com escala |
| `listar_vendedores` | `escala:read` | id, nome, ativo |
| `ver_cronograma` (ano) | `escala:read` | vendorsPerDay, entradas (vendedores por nome, locked, closed, vendorsCount), pontos |
| `ver_feriados` (ano) | `escala:read` | Feriados e datas especiais |
| `estatisticas` (ano) | `escala:read` | Domingo = 1, feriado = 2; totais por vendedor |
| `atualizar_entry` (ano, data, vendorIds?, locked?, closed?, vendorsCount?) | `escala:write` | Altera uma entrada; devolve antes/depois |

Regras de `atualizar_entry`: a entrada e os `vendorIds` têm de ser do usuário do token; entrada travada só
muda se `locked` for enviado explicitamente (`locked=false` destrava); `vendorsCount=null` volta ao padrão do ano.

## Exemplos de uso

- "Quem trabalha nos domingos de março de 2026?" → `ver_cronograma` (ano 2026).
- "Quantos pontos cada vendedor tem este ano?" → `estatisticas`.
- "Troque a Matilde pela Lúcia em 2026-03-15." → `listar_vendedores` + `atualizar_entry`.
- "Trave o dia 2026-04-05." → `atualizar_entry` com `locked: true`.

## O que NÃO é exposto

- **Geração do cronograma** (`gerar_cronograma`): é feita só na UI.
- Criar/editar/remover vendedores, feriados e cronogramas; importação/exportação.
- Dados de outros usuários, inclusive para administradores (o `sub` do token define o escopo).
- Acesso ao banco: o MCP reutiliza a camada `lib/db/user-data.ts` (queries parametrizadas por `userId`).

## Limites

- 60 requisições por minuto por usuário (em memória, por instância); acima disso responde `429` com `Retry-After`.
- Apenas `POST` em `/api/mcp`; `GET`/`DELETE` respondem `405` (sem sessão MCP nem stream SSE).

## Operação

- As tabelas OAuth vêm de `db/migrations/0002_mcp_oauth.sql`, aplicada pelo `scripts/migrate.mjs` no boot do container.
- `APP_URL` define o issuer e o *audience* dos tokens: tem de ser a URL pública exata.
- Smoke: `node scripts/mcp-smoke.mjs [baseUrl]` (precisa de banco com a migration aplicada para os passos 2–4).
