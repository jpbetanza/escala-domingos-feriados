import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import './globals.css'
import { AppSidebar } from '@/components/app-sidebar'
import { Toaster } from '@/components/ui/sonner'
import { AuthProvider } from '@/components/auth-provider'

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
})

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
})

// Force server-side rendering on every request so process.env values
// (set in Portainer at runtime) are read fresh, not captured at build time.
// Also keeps the build from needing a database.
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Escala Loja',
  description: 'Cronograma de vendedores para domingos e feriados',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="pt-BR">
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`} suppressHydrationWarning>
        <AuthProvider>
          <div className="flex min-h-screen md:h-screen md:overflow-hidden">
            <AppSidebar />
            <main className="flex-1 min-w-0 pb-20 md:h-screen md:overflow-y-auto md:pb-0">{children}</main>
          </div>
          <Toaster position="top-center" />
        </AuthProvider>
      </body>
    </html>
  )
}
