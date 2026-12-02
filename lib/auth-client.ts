import { createAuthClient } from 'better-auth/react'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'

// Mesma origem do app: sem baseURL, o client usa /api/auth relativo.
// oauthProviderClient() anexa a query assinada do /authorize (oauth_query) ao login
// social e ao consentimento, para o fluxo OAuth do MCP retomar depois.
export const authClient = createAuthClient({
  plugins: [oauthProviderClient()],
})
