# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev      # Start dev server
npm run build    # Production build
npm run lint     # Run ESLint
```

No test suite is configured.

## Architecture

**Escala Loja** is a Next.js 16 App Router app for auto-generating vendor work schedules (Sundays and holidays). All data is scoped per authenticated user in a **self-hosted Postgres** (no Supabase any more — see `MIGRATION-PLAN.md`).

### Data flow

```
Postgres ← lib/db/actions.ts (Server Actions) ← lib/store.ts (Zustand) ← React components
```

- `lib/store.ts` — Zustand store (no `persist`). All actions are async and apply **optimistic updates** with rollback on error via `toast.error`. Every action checks `userId` and returns early if null.
- `lib/db/actions.ts` — All DB read/write functions, as Server Actions. They run only on the server; the browser never talks to the database.
- `lib/db/authz.ts` — `requireSession()`, `isAdmin()` and `scopedUserId()`: with no RLS, **every** query must take `user_id` from `scopedUserId()`. A non-admin passing someone else's `targetUserId` gets `Acesso negado`.
- `lib/db/pool.ts` — lazy `pg.Pool` singleton (`DATABASE_URL`).
- `lib/auth.ts` / `lib/auth-client.ts` — better-auth with the Google provider; session lives in `escala_sessions`. `proxy.ts` only checks that the session cookie exists (UX gate); route handlers and actions validate for real.
- `components/auth-provider.tsx` — Client component wrapping the entire app. On mount it calls the `bootstrap()` Server Action (session user + manageable users + default vendors for a new user).
- `proxy.ts` — Route protection (Next.js 16 renames `middleware.ts` → `proxy.ts`; the exported function must be named `proxy`, not `middleware`). `/api/*` without a session cookie answers `401` JSON instead of redirecting.

### Scheduling algorithm (`lib/scheduler.ts`)

- All dates (sundays + holidays) are merged into a single **chronological** list and processed in one pass.
- A greedy round-robin assigns vendors sorted by ascending workload count (separate counts for sundays vs holidays to keep per-type balance).
- **No-consecutive constraint**: vendors from the previous date are moved to the back of the candidate list. If all vendors were in the previous date (too few vendors), the constraint is relaxed gracefully.
- A real holiday that falls on a Sunday is counted as a `holiday` (2 points), not a `sunday`. A special date (`type = 'special'`) on a Sunday stays a `sunday`.
- Locked entries are excluded from regeneration but their counts seed the greedy algorithm so balance is maintained. Locked entries also update the no-consecutive state so entries following them respect the constraint.
- A closed day resets the consecutive state (no constraint on the next date).
- `ScheduleEntry.vendorsCount` (column `vendors_count`, NULL = yearly default) overrides `Schedule.vendorsPerDay` for one date. Non-locked entries keep their override across regenerations; it is set from the − / + stepper in `EntryEditDialog`.
- `computeStats` scores each vendor: sunday = 1 point, holiday = 2 points.

### Postgres tables

Schema lives in `db/migrations/0001_init.sql` and is applied by `scripts/migrate.mjs` (runs on container boot: `pg_advisory_lock`, one transaction per file, exit 1 on failure). No RLS — ownership is enforced in code by `lib/db/authz.ts`, so **every query must filter by the `user_id` returned from `scopedUserId()`**.

User-owned tables: `escala_vendors`, `escala_holidays`, `escala_schedules`, `escala_entries`. Auth tables (better-auth): `escala_users`, `escala_accounts`, `escala_sessions`, `escala_verifications`. Admin allowlist: `escala_admins` (email based; add a row to grant admin).

Required env vars: `DATABASE_URL`, `AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL`, plus `FERIADOS_API_KEY` for the holiday proxy.

Google login is configured in the Google Cloud Console; the callback is `https://<host>/api/auth/callback/google` (handled by `app/api/auth/[...all]/route.ts`).

### UI stack

- shadcn/ui components with Tailwind CSS v4. Global styles in `app/globals.css` use `@import "shadcn/tailwind.css"`.
- Notifications use **sonner** (shadcn toast is deprecated in this project).
- `AppSidebar` renders a desktop sidebar + a mobile bottom nav bar (main content uses `pb-20 md:pb-0` to clear it).
- Dark mode is supported via `next-themes`.
- Forms use **react-hook-form** + **zod** for validation.

### API routes

- `app/api/cidades/route.ts` — proxies the IBGE API to list municipalities by state (cached 24 h).
- `app/api/feriados-municipais/route.ts` — proxies calendario.com.br to fetch municipal/state holidays; the response is XOR-decoded from base64 before being parsed as XML. Returns holidays of `type_code` 2 or 3 only.

### MCP

O app também é servidor MCP remoto com OAuth 2.1 (`@better-auth/mcp`, plugin `mcp()` em `lib/auth.ts` — substitui `oauthProvider()`, nunca registrar os dois). Endpoint `app/api/mcp/route.ts` (stateless, `requireMcpAuth`, rate limit 60/min), tools em `lib/mcp/server.ts`, dados em `lib/db/user-data.ts` (recebe `userId` do `sub` do token; **não** é `'use server'`), consentimento em `app/oauth/consent`, metadata em `app/.well-known/*`. `proxy.ts` deixa `/.well-known/*` e `/api/mcp` passarem (o MCP valida o bearer sozinho). Detalhes, scopes e config de cliente: [docs/mcp.md](docs/mcp.md).

## Known gotchas

- **date-fns v4**: `isSunday` cannot be passed directly as a `.filter()` callback due to `ContextOptions` type — always wrap: `.filter((d) => isSunday(d))`.
- **Next.js 16 middleware**: The file is `proxy.ts` at the root, exporting an async function named `proxy` (not `middleware`).
- **Zustand v5**: No `persist` middleware — data is always fetched fresh from Supabase on auth.
- **nanoid** generates IDs client-side before DB writes (optimistic pattern).
- `dbSetSchedule` does a full delete-then-reinsert of entries for the year (not incremental).
