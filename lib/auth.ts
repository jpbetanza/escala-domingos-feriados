import { betterAuth } from 'better-auth'
import { nextCookies } from 'better-auth/next-js'
import { jwt } from 'better-auth/plugins'
import { mcp } from '@better-auth/mcp'
import { getPool } from '@/lib/db/pool'

// Env lida de forma tolerante: o `next build` roda sem GOOGLE_* / AUTH_SECRET.
// Em runtime o stack tem de fornecer todas (ver MIGRATION-PLAN.md, seção 8.2).
const appUrl = process.env.APP_URL

/** Identificador (audience) do servidor MCP; os tokens emitidos ficam presos a ele. */
export const MCP_RESOURCE = `${appUrl ?? 'http://localhost:3000'}/api/mcp`

/** Scopes OAuth do MCP: leitura e escrita nos dados do próprio usuário. */
export const MCP_SCOPE_READ = 'escala:read'
export const MCP_SCOPE_WRITE = 'escala:write'

// camelCase -> snake_case, para mapear as colunas das tabelas do plugin OAuth.
const snake = (names: string[]): Record<string, string> =>
  Object.fromEntries(names.map((n) => [n, n.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)]))

export const auth = betterAuth({
  database: getPool(),
  secret: process.env.AUTH_SECRET,
  baseURL: appUrl,
  trustedOrigins: appUrl ? [appUrl] : [],

  // Tabelas e colunas com prefixo `escala_` e snake_case (ver db/migrations/0001_init.sql).
  user: {
    modelName: 'escala_users',
    fields: {
      emailVerified: 'email_verified',
      image: 'avatar_url',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  session: {
    modelName: 'escala_sessions',
    fields: {
      userId: 'user_id',
      expiresAt: 'expires_at',
      ipAddress: 'ip_address',
      userAgent: 'user_agent',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  account: {
    modelName: 'escala_accounts',
    fields: {
      userId: 'user_id',
      accountId: 'account_id',
      providerId: 'provider_id',
      accessToken: 'access_token',
      refreshToken: 'refresh_token',
      idToken: 'id_token',
      accessTokenExpiresAt: 'access_token_expires_at',
      refreshTokenExpiresAt: 'refresh_token_expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  verification: {
    modelName: 'escala_verifications',
    // Sem secondary storage já é o comportamento; explicitar dá ao tipo uma propriedade
    // em comum com o que requireMcpAuth espera (senão o TS rejeita `auth` como argumento).
    storeInDatabase: true,
    fields: {
      expiresAt: 'expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },

  // Os ids são gerados pelo banco (gen_random_uuid()); escala_users.id é uuid
  // porque as tabelas de dados referenciam essa coluna.
  advanced: {
    database: { generateId: 'uuid' },
  },

  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      // Atualiza nome/avatar a cada login.
      overrideUserInfoOnSignIn: true,
    },
  },

  // O plugin jwt assina os access tokens; o /token dele fica desligado porque
  // o fluxo OAuth emite os tokens em /oauth2/token.
  disabledPaths: ['/token'],

  plugins: [
    jwt({
      schema: {
        jwks: {
          modelName: 'escala_jwks',
          fields: snake(['publicKey', 'privateKey', 'createdAt', 'expiresAt']),
        },
      },
    }),
    // mcp() É o provedor OAuth (substitui oauthProvider(); não registrar os dois).
    mcp({
      resource: MCP_RESOURCE,
      loginPage: '/login',
      consentPage: '/oauth/consent',
      scopes: ['openid', 'profile', 'email', 'offline_access', MCP_SCOPE_READ, MCP_SCOPE_WRITE],
      // Clientes MCP (Claude Desktop, Cursor...) se registram sozinhos, sem sessão (RFC 7591).
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      schema: {
        oauthClient: {
          modelName: 'escala_oauth_clients',
          fields: {
            requirePKCE: 'require_pkce', // o snake() geraria require_p_k_c_e
            ...snake([
            'clientId', 'clientSecret', 'clientDiscoveryId', 'skipConsent', 'enableEndSession',
            'subjectType', 'clientCredentialsScopes', 'userId', 'createdAt', 'updatedAt',
            'softwareId', 'softwareVersion', 'softwareStatement', 'redirectUris',
            'postLogoutRedirectUris', 'backchannelLogoutUri', 'backchannelLogoutSessionRequired',
            'tokenEndpointAuthMethod', 'applicationType', 'jwksUri', 'grantTypes', 'responseTypes',
            'dpopBoundAccessTokens', 'referenceId',
            ]),
          },
        },
        oauthResource: {
          modelName: 'escala_oauth_resources',
          fields: snake([
            'accessTokenTtl', 'refreshTokenTtl', 'signingAlgorithm', 'signingKeyId', 'allowedScopes',
            'customClaims', 'dpopBoundAccessTokensRequired', 'createdAt', 'updatedAt', 'policyVersion',
          ]),
        },
        oauthClientResource: {
          modelName: 'escala_oauth_client_resources',
          fields: snake(['clientId', 'resourceId', 'createdAt']),
        },
        oauthRefreshToken: {
          modelName: 'escala_oauth_refresh_tokens',
          fields: snake([
            'clientId', 'sessionId', 'userId', 'referenceId', 'authorizationCodeId',
            'requestedUserInfoClaims', 'expiresAt', 'createdAt', 'rotatedAt',
            'rotationReplayResponse', 'rotationReplayExpiresAt', 'authTime',
          ]),
        },
        oauthAccessToken: {
          modelName: 'escala_oauth_access_tokens',
          fields: snake([
            'clientId', 'sessionId', 'userId', 'referenceId', 'authorizationCodeId',
            'requestedUserInfoClaims', 'refreshId', 'expiresAt', 'createdAt',
          ]),
        },
        oauthConsent: {
          modelName: 'escala_oauth_consents',
          fields: snake(['clientId', 'userId', 'referenceId', 'requestedUserInfoClaims', 'createdAt', 'updatedAt']),
        },
        oauthClientAssertion: {
          modelName: 'escala_oauth_client_assertions',
          fields: snake(['expiresAt']),
        },
      },
    }),
    // nextCookies() tem de ser o último plugin.
    nextCookies(),
  ],
})
