'use client'

import { useEffect, useRef } from 'react'
import { useStore } from '@/lib/store'
import { Loader2 } from 'lucide-react'
import { usePathname } from 'next/navigation'

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { bootstrap, isLoadingData } = useStore()
  const pathname = usePathname()
  // Guards against a second bootstrap (React strict mode runs effects twice in dev).
  const startedRef = useRef(false)

  const isAuthRoute = pathname.startsWith('/login')

  // Sessions come from a cookie validated server-side: on any protected route the
  // bootstrap action returns the session user (or redirects to /login), seeds the
  // default vendors for new users and the store loads the active user's data.
  useEffect(() => {
    if (isAuthRoute) {
      startedRef.current = false
      return
    }
    if (startedRef.current || useStore.getState().sessionUserId) return
    startedRef.current = true
    void bootstrap()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthRoute])

  // Show spinner while loading data on protected routes
  if (!isAuthRoute && isLoadingData) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return <>{children}</>
}
