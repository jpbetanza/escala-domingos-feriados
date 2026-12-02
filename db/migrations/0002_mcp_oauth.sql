-- 0002_mcp_oauth: tabelas do plugin MCP/OAuth 2.1 (@better-auth/mcp + jwt()).
-- Nomes de tabela/coluna espelham o mapeamento snake_case de lib/auth.ts.
-- Arrays e json viram jsonb (é assim que o adapter do better-auth grava `string[]`/`json`).
-- Sem RLS: as tabelas só são lidas/escritas pelo próprio plugin, no servidor.

-- Chaves de assinatura dos access tokens (plugin jwt)
create table if not exists escala_jwks (
  id          text primary key default gen_random_uuid()::text,
  public_key  text not null,
  private_key text not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz,
  alg         text,
  crv         text
);

create table if not exists escala_oauth_clients (
  id                                  text primary key default gen_random_uuid()::text,
  client_id                           text not null unique,
  client_secret                       text,
  client_discovery_id                 text,
  disabled                            boolean default false,
  skip_consent                        boolean,
  enable_end_session                  boolean,
  subject_type                        text,
  scopes                              jsonb,
  client_credentials_scopes           jsonb default '[]'::jsonb,
  user_id                             uuid references escala_users(id) on delete cascade,
  created_at                          timestamptz default now(),
  updated_at                          timestamptz default now(),
  name                                text,
  uri                                 text,
  icon                                text,
  contacts                            jsonb,
  tos                                 text,
  policy                              text,
  software_id                         text,
  software_version                    text,
  software_statement                  text,
  redirect_uris                       jsonb not null,
  post_logout_redirect_uris           jsonb,
  backchannel_logout_uri              text,
  backchannel_logout_session_required boolean,
  token_endpoint_auth_method          text,
  application_type                    text,
  jwks                                text,
  jwks_uri                            text,
  grant_types                         jsonb,
  response_types                      jsonb,
  require_pkce                        boolean,
  dpop_bound_access_tokens            boolean default false,
  reference_id                        text,
  metadata                            jsonb
);
create index if not exists escala_oauth_clients_user_id_idx on escala_oauth_clients (user_id);

create table if not exists escala_oauth_resources (
  id                                 text primary key default gen_random_uuid()::text,
  identifier                         text not null unique,
  name                               text not null,
  access_token_ttl                   integer,
  refresh_token_ttl                  integer,
  signing_algorithm                  text,
  signing_key_id                     text,
  allowed_scopes                     jsonb,
  custom_claims                      jsonb,
  dpop_bound_access_tokens_required  boolean default false,
  disabled                           boolean default false,
  created_at                         timestamptz default now(),
  updated_at                         timestamptz default now(),
  policy_version                     integer default 1,
  metadata                           jsonb
);

-- clientId/resourceId referenciam client_id / identifier (não o id interno).
create table if not exists escala_oauth_client_resources (
  id          text primary key default gen_random_uuid()::text,
  client_id   text not null references escala_oauth_clients(client_id) on delete cascade,
  resource_id text not null references escala_oauth_resources(identifier) on delete cascade,
  metadata    jsonb,
  created_at  timestamptz default now(),
  unique (client_id, resource_id)
);
create index if not exists escala_oauth_client_resources_client_idx on escala_oauth_client_resources (client_id);
create index if not exists escala_oauth_client_resources_resource_idx on escala_oauth_client_resources (resource_id);

create table if not exists escala_oauth_refresh_tokens (
  id                         text primary key default gen_random_uuid()::text,
  token                      text not null unique,
  client_id                  text not null references escala_oauth_clients(client_id),
  session_id                 text references escala_sessions(id) on delete set null,
  user_id                    uuid not null references escala_users(id) on delete cascade,
  reference_id               text,
  authorization_code_id      text,
  resources                  jsonb,
  requested_user_info_claims jsonb,
  expires_at                 timestamptz,
  created_at                 timestamptz default now(),
  revoked                    timestamptz,
  rotated_at                 timestamptz,
  rotation_replay_response   text,
  rotation_replay_expires_at timestamptz,
  auth_time                  timestamptz,
  confirmation               jsonb,
  scopes                     jsonb not null
);
create index if not exists escala_oauth_refresh_tokens_client_idx on escala_oauth_refresh_tokens (client_id);
create index if not exists escala_oauth_refresh_tokens_session_idx on escala_oauth_refresh_tokens (session_id);
create index if not exists escala_oauth_refresh_tokens_user_idx on escala_oauth_refresh_tokens (user_id);
create index if not exists escala_oauth_refresh_tokens_code_idx on escala_oauth_refresh_tokens (authorization_code_id);

create table if not exists escala_oauth_access_tokens (
  id                         text primary key default gen_random_uuid()::text,
  token                      text unique,
  client_id                  text not null references escala_oauth_clients(client_id),
  session_id                 text references escala_sessions(id) on delete set null,
  user_id                    uuid references escala_users(id) on delete cascade,
  reference_id               text,
  authorization_code_id      text,
  resources                  jsonb,
  requested_user_info_claims jsonb,
  refresh_id                 text references escala_oauth_refresh_tokens(id),
  expires_at                 timestamptz,
  created_at                 timestamptz default now(),
  revoked                    timestamptz,
  confirmation               jsonb,
  scopes                     jsonb not null
);
create index if not exists escala_oauth_access_tokens_client_idx on escala_oauth_access_tokens (client_id);
create index if not exists escala_oauth_access_tokens_session_idx on escala_oauth_access_tokens (session_id);
create index if not exists escala_oauth_access_tokens_user_idx on escala_oauth_access_tokens (user_id);
create index if not exists escala_oauth_access_tokens_code_idx on escala_oauth_access_tokens (authorization_code_id);
create index if not exists escala_oauth_access_tokens_refresh_idx on escala_oauth_access_tokens (refresh_id);

create table if not exists escala_oauth_consents (
  id                         text primary key default gen_random_uuid()::text,
  client_id                  text not null references escala_oauth_clients(client_id),
  user_id                    uuid references escala_users(id) on delete cascade,
  reference_id               text,
  resources                  jsonb,
  requested_user_info_claims jsonb,
  scopes                     jsonb not null,
  created_at                 timestamptz default now(),
  updated_at                 timestamptz default now()
);
create index if not exists escala_oauth_consents_client_idx on escala_oauth_consents (client_id);
create index if not exists escala_oauth_consents_user_idx on escala_oauth_consents (user_id);

create table if not exists escala_oauth_client_assertions (
  id         text primary key,
  expires_at timestamptz not null
);
