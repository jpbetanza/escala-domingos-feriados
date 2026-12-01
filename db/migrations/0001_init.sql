-- 0001_init: schema inicial do Escala Loja em Postgres próprio (substitui o Supabase).
-- Reconciliado com o schema que o better-auth espera (modelName/fields em lib/auth.ts).
-- Os ids das tabelas de auth são gerados pelo banco (advanced.database.generateId = 'uuid').
-- Sem RLS: a autorização é imposta em lib/db/authz.ts (ver MIGRATION-PLAN.md, seção 4.3).

-- ─── Usuários (substitui auth.users + escala_user_profiles) ──────────────────
create table if not exists escala_users (
  id             uuid primary key default gen_random_uuid(),
  google_sub     text unique, -- preenchido pelo trigger abaixo; nullable porque o user é inserido antes da account
  email          text not null,
  email_verified boolean not null default false,
  name           text not null default '',
  avatar_url     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists escala_users_email_lower_key on escala_users (lower(email));

-- ─── Tabelas da lib de auth ──────────────────────────────────────────────────
create table if not exists escala_sessions (
  id         text primary key default gen_random_uuid()::text,
  user_id    uuid not null references escala_users(id) on delete cascade,
  token      text not null unique,
  expires_at timestamptz not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists escala_sessions_user_id_idx on escala_sessions (user_id);

create table if not exists escala_accounts (
  id                       text primary key default gen_random_uuid()::text,
  user_id                  uuid not null references escala_users(id) on delete cascade,
  account_id               text not null,
  provider_id              text not null,
  access_token             text,
  refresh_token            text,
  id_token                 text,
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  scope                    text,
  password                 text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (provider_id, account_id)
);
create index if not exists escala_accounts_user_id_idx on escala_accounts (user_id);

create table if not exists escala_verifications (
  id         text primary key default gen_random_uuid()::text,
  identifier text not null,
  value      text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists escala_verifications_identifier_idx on escala_verifications (identifier);

-- google_sub = account_id da conta Google (independe da API da lib)
create or replace function escala_set_google_sub() returns trigger language plpgsql as $$
begin
  if new.provider_id = 'google' then
    update escala_users set google_sub = new.account_id, updated_at = now() where id = new.user_id;
  end if;
  return new;
end $$;

drop trigger if exists escala_accounts_google_sub on escala_accounts;
create trigger escala_accounts_google_sub after insert on escala_accounts
  for each row execute function escala_set_google_sub();

-- ─── Admin: allowlist por e-mail ─────────────────────────────────────────────
create table if not exists escala_admins (
  email      text primary key check (email = lower(email)),
  created_at timestamptz not null default now()
);
insert into escala_admins (email) values ('jpbetanza@gmail.com') on conflict do nothing;

-- ─── Dados do app ────────────────────────────────────────────────────────────
-- ids text gerados pelo nanoid no cliente; datas continuam text YYYY-MM-DD.
create table if not exists escala_vendors (
  id         text not null,
  user_id    uuid not null references escala_users(id) on delete cascade,
  name       text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (id, user_id)
);

create table if not exists escala_holidays (
  id      text not null,
  user_id uuid not null references escala_users(id) on delete cascade,
  year    integer not null,
  date    text not null,
  name    text not null,
  type    text not null default 'holiday' check (type in ('holiday', 'special')),
  primary key (id, user_id)
);

create table if not exists escala_schedules (
  user_id         uuid not null references escala_users(id) on delete cascade,
  year            integer not null,
  vendors_per_day integer not null check (vendors_per_day in (2, 3)),
  updated_at      timestamptz not null default now(),
  primary key (user_id, year)
);

create table if not exists escala_entries (
  id            text not null,
  user_id       uuid not null references escala_users(id) on delete cascade,
  year          integer not null,
  date          text not null,
  type          text not null check (type in ('sunday', 'holiday')),
  vendor_ids    text[] not null default '{}',
  closed        boolean not null default false,
  locked        boolean not null default false,
  note          text,
  vendors_count integer check (vendors_count is null or vendors_count >= 1),
  primary key (id, user_id),
  unique (user_id, year, date)
);

-- Toda consulta filtra por user_id; as PKs começam por id.
create index if not exists escala_vendors_user_id_idx on escala_vendors (user_id);
create index if not exists escala_holidays_user_year_idx on escala_holidays (user_id, year);
