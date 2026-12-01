import { createAuthClient } from 'better-auth/react'

// Mesma origem do app: sem baseURL, o client usa /api/auth relativo.
export const authClient = createAuthClient()
