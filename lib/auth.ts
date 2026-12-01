import { betterAuth } from 'better-auth'
import { nextCookies } from 'better-auth/next-js'
import { getPool } from '@/lib/db/pool'

// Env lida de forma tolerante: o `next build` roda sem GOOGLE_* / AUTH_SECRET.
// Em runtime o stack tem de fornecer todas (ver MIGRATION-PLAN.md, seção 8.2).
const appUrl = process.env.APP_URL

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

  // nextCookies() tem de ser o último plugin.
  plugins: [nextCookies()],
})
