create extension if not exists "pgcrypto";
-- Usado no login e no cadastro de Pessoas para comparar o usuário de acesso
-- ignorando acentos (ex.: "joao" e "joão" devem ser tratados como o mesmo
-- identificador) — ver login() em authService.ts.
create extension if not exists "unaccent";

do $$
begin
  if not exists (select 1 from pg_type where typname = 'user_role') then
    create type user_role as enum ('admin_geral', 'sindico', 'subsindico', 'proprietario', 'inquilino');
  elsif not exists (
    select 1
    from pg_enum
    where enumlabel = 'admin_geral'
      and enumtypid = 'user_role'::regtype
  ) then
    alter type user_role add value 'admin_geral' before 'sindico';
  end if;

  if not exists (select 1 from pg_type where typname = 'expense_status') then
    create type expense_status as enum ('open', 'paid', 'canceled');
  end if;

  if not exists (select 1 from pg_type where typname = 'invoice_status') then
    create type invoice_status as enum ('pending_provider', 'issued', 'paid', 'overdue', 'canceled');
  end if;
end $$;

create table if not exists condominiums (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  cnpj text unique,
  address text,
  created_at timestamptz not null default now()
);

alter table condominiums add column if not exists phone text;
alter table condominiums add column if not exists email text;

create table if not exists whatsapp_integrations (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null unique references condominiums(id) on delete cascade,
  phone_number_id text not null,
  access_token text not null,
  business_account_id text,
  template_name text not null default 'aviso_condominio',
  template_language text not null default 'pt_BR',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists unit_types (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  name text not null,
  fee_cents integer not null check (fee_cents > 0),
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (condominium_id, name)
);

create table if not exists blocks (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (condominium_id, name)
);

create table if not exists units (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  block_id uuid not null references blocks(id) on delete cascade,
  number text not null,
  unit_type_id uuid references unit_types(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (block_id, number)
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  password_hash text not null,
  role user_role not null default 'proprietario',
  condominium_id uuid references condominiums(id) on delete set null,
  full_name text,
  cpf text,
  email text,
  phone text,
  unit text,
  unit_type_id uuid references unit_types(id) on delete set null,
  street text,
  address_number text,
  address_complement text,
  neighborhood text,
  city text,
  state char(2),
  postal_code text,
  created_at timestamptz not null default now()
);

alter table users add column if not exists cpf text;
alter table users add column if not exists unit_type_id uuid references unit_types(id) on delete set null;
alter table users add column if not exists street text;
alter table users add column if not exists address_number text;
alter table users add column if not exists address_complement text;
alter table users add column if not exists neighborhood text;
alter table users add column if not exists city text;
alter table users add column if not exists state char(2);
alter table users add column if not exists postal_code text;
alter table users add column if not exists login_enabled boolean not null default true;
alter table users add column if not exists billing_exempt boolean not null default false;
alter table users add column if not exists preferred_due_day smallint not null default 10 check (preferred_due_day in (10,20));
alter table users add column if not exists unit_id uuid references units(id) on delete set null;
alter table users add column if not exists must_change_password boolean not null default false;
alter table users add column if not exists deleted_at timestamptz;
alter table users add column if not exists terms_accepted_version text;
alter table users add column if not exists terms_accepted_at timestamptz;
alter table users add column if not exists tour_completed_version text;
alter table users add column if not exists tour_completed_at timestamptz;
-- Informacional, só relevante para role='proprietario': marca que o dono não
-- mora na própria unidade porque a aluga a um terceiro não cadastrado no
-- sistema. Não afeta cobrança, moradia (unit_occupancies) nem posse
-- (unit_ownerships) — serve só para as estatísticas do Painel de usuários.
alter table users add column if not exists unit_rented_to_tenant boolean not null default false;

create table if not exists user_terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  terms_version text not null,
  accepted_at timestamptz not null default now(),
  ip_address text,
  user_agent text,
  unique (user_id, terms_version)
);

create table if not exists user_tour_completions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  tour_version text not null,
  completed_at timestamptz not null default now(),
  unique (user_id, tour_version)
);

create table if not exists unit_occupancies (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references units(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  is_representative boolean not null default false,
  started_at date not null default current_date,
  ended_at date,
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);

create unique index if not exists unit_occupancies_active_user
  on unit_occupancies(unit_id, user_id) where ended_at is null;
create unique index if not exists unit_occupancies_one_representative
  on unit_occupancies(unit_id) where ended_at is null and is_representative = true;

-- Marca, entre os moradores cadastrados de uma unidade, quem deve ser
-- efetivamente cobrado (ex.: inquilino que paga no lugar do proprietário).
-- Não afeta emissão de boleto nem visibilidade de faturas — só indica, na
-- tela de Unidades, qual morador o síndico deve selecionar como pagador ao
-- gerar a cobrança. Os dados do boleto continuam vindo do cadastro (cpf,
-- full_name, endereço) de quem for de fato selecionado.
alter table unit_occupancies add column if not exists is_financial_responsible boolean not null default false;
create unique index if not exists unit_occupancies_one_financial_responsible
  on unit_occupancies(unit_id) where ended_at is null and is_financial_responsible = true;

-- Posse de unidade, separada de moradia (unit_occupancies acima). Um
-- proprietário que não mora na unidade não deve virar "morador" para fins
-- de avisos/enquetes/ocorrências, mas precisa ver (não pagar/gerenciar) os
-- débitos daquela unidade — daí a tabela dedicada.
create table if not exists unit_ownerships (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references units(id) on delete cascade,
  owner_user_id uuid not null references users(id) on delete cascade,
  started_at date not null default current_date,
  ended_at date,
  created_at timestamptz not null default now(),
  created_by uuid references users(id),
  check (ended_at is null or ended_at >= started_at)
);

create unique index if not exists unit_ownerships_active_owner
  on unit_ownerships(unit_id, owner_user_id) where ended_at is null;

-- Proprietário que não mora também pode ser o responsável financeiro (ele
-- paga o condomínio, o inquilino só mora). A marca fica na posse; a regra
-- de um único responsável por unidade vale somando as duas tabelas e é
-- garantida pela API (PATCH /units/:id/financial-responsible limpa ambas).
alter table unit_ownerships add column if not exists is_financial_responsible boolean not null default false;
create unique index if not exists unit_ownerships_one_financial_responsible
  on unit_ownerships(unit_id) where ended_at is null and is_financial_responsible = true;

-- O proprietário que não mora também pode ser o representante da unidade
-- (ex.: unidade vazia, ou o síndico prefere tratar com o dono). Mesma regra
-- do responsável financeiro: um só por unidade somando moradia e posse,
-- garantida pela API (PATCH /units/:id/representative limpa ambas).
alter table unit_ownerships add column if not exists is_representative boolean not null default false;
create unique index if not exists unit_ownerships_one_representative
  on unit_ownerships(unit_id) where ended_at is null and is_representative = true;

create table if not exists polls (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  title text not null,
  description text,
  status text not null default 'draft' check (status in ('draft','open','closed','canceled')),
  closes_at timestamptz,
  created_by uuid not null references users(id) on delete restrict,
  published_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  label text not null,
  position smallint not null check (position >= 0),
  unique (poll_id, position)
);

create table if not exists poll_votes (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  option_id uuid not null references poll_options(id) on delete restrict,
  user_id uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (poll_id, user_id)
);

create index if not exists polls_condominium_idx on polls(condominium_id, status, created_at desc);
create index if not exists poll_options_poll_idx on poll_options(poll_id, position);
create index if not exists poll_votes_poll_idx on poll_votes(poll_id, option_id);

create table if not exists reservable_spaces (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  name text not null,
  description text,
  rules text,
  capacity integer check (capacity is null or capacity > 0),
  available_from time not null default '08:00',
  available_until time not null default '23:00',
  -- 'horario': morador escolhe um intervalo dentro de available_from/until.
  -- 'dia_inteiro': a reserva ocupa o dia local inteiro (00:00-24:00), sem
  -- horário — available_from/until ficam sem uso para esses espaços.
  reservation_mode text not null default 'horario' check (reservation_mode in ('dia_inteiro','horario')),
  active boolean not null default true,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (condominium_id, name)
);
alter table reservable_spaces add column if not exists available_from time not null default '08:00';
alter table reservable_spaces add column if not exists available_until time not null default '23:00';
alter table reservable_spaces add column if not exists reservation_mode text not null default 'horario' check (reservation_mode in ('dia_inteiro','horario'));

create table if not exists space_reservations (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  space_id uuid not null references reservable_spaces(id) on delete restrict,
  requested_by uuid not null references users(id) on delete restrict,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  purpose text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','canceled')),
  reviewed_by uuid references users(id) on delete set null,
  review_note text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists space_schedule_blocks (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  space_id uuid not null references reservable_spaces(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

-- Se o espaço aceita convidados de fora do condomínio. Espaços antigos ficam
-- com true (comportamento de antes); o síndico escolhe ao cadastrar/editar.
alter table reservable_spaces add column if not exists allows_external_guests boolean not null default true;

-- Lista de convidados informada pelo morador ao solicitar a reserva. O total
-- (solicitante + convidados) não pode passar da capacidade do espaço.
create table if not exists space_reservation_guests (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  reservation_id uuid not null references space_reservations(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  document text check (document is null or char_length(document) <= 30),
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists space_reservation_guests_reservation_idx on space_reservation_guests(reservation_id, position);

create index if not exists reservable_spaces_condo_idx on reservable_spaces(condominium_id, active, name);
create index if not exists space_reservations_schedule_idx on space_reservations(space_id, starts_at, ends_at) where status in ('pending','approved');
create index if not exists space_schedule_blocks_idx on space_schedule_blocks(space_id, starts_at, ends_at);

-- A tipologia pertence à unidade. Migra vínculos antigos e remove a cópia da pessoa.
update units target
set unit_type_id = legacy.unit_type_id
from users legacy
where legacy.unit_id = target.id
  and target.unit_type_id is null
  and legacy.unit_type_id is not null;
update users set unit_type_id = null where unit_id is not null and unit_type_id is not null;

-- Perfis extras de um mesmo login (ex.: síndico que também é proprietário
-- de uma unidade). O perfil "padrão" continua sendo role/condominium_id
-- direto na linha de `users`; esta tabela só guarda os adicionais, trocados
-- manualmente via POST /auth/switch-profile. MVP: mesmo condomínio da
-- pessoa (ver check abaixo não cobre isso — validado na rota de concessão).
create table if not exists user_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  role user_role not null,
  condominium_id uuid not null references condominiums(id) on delete cascade,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (role <> 'admin_geral')
);

create unique index if not exists user_profiles_unique
  on user_profiles(user_id, role, condominium_id);

create table if not exists refresh_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- Perfil ativo desta sessão (null = padrão). Sem isso, um /auth/refresh em
-- segundo plano (o app já faz isso silenciosamente) reverteria o usuário
-- para o perfil padrão no meio de uma sessão trocada via switch-profile.
alter table refresh_tokens add column if not exists active_profile_id uuid references user_profiles(id) on delete set null;

-- Sessão que substituiu esta na rotação (refresh/switch-profile). Diferencia
-- "revogada por rotação" de "revogada por logout/suspensão" e permite
-- recuperar a sessão quando o celular perdeu a resposta da renovação (ver
-- validateRefreshSession em authService.ts).
alter table refresh_tokens add column if not exists replaced_by uuid references refresh_tokens(id) on delete set null;

-- Prazo das sessões (ver SESSION_POLICY em authService): session_started_at é
-- o login que originou a cadeia de rotações — passa adiante a cada renovação
-- e limita a duração total, mesmo com uso contínuo. IP e aparelho da última
-- renovação alimentam a tela "Dispositivos conectados".
alter table refresh_tokens add column if not exists session_started_at timestamptz not null default now();
alter table refresh_tokens add column if not exists ip_address text;
alter table refresh_tokens add column if not exists user_agent text;
create index if not exists refresh_tokens_user_active_idx on refresh_tokens(user_id) where revoked_at is null;
-- Até 24/10/2026 a produção emitia sessões de ~100 anos (JWT_REFRESH_EXPIRES_IN).
-- Traz as ativas para o prazo novo; idempotente (sessões novas nunca passam disso).
update refresh_tokens set expires_at = now() + interval '14 days'
where revoked_at is null and expires_at > now() + interval '14 days';

-- Registro de toda ação de escrita autenticada (POST/PUT/PATCH/DELETE): quem,
-- de qual sessão, IP e aparelho. É o que permite responder "fui eu mesmo que
-- fiz isto?" — o audit_log descreve a ação, este registra a origem.
create table if not exists request_log (
  id bigserial primary key,
  user_id uuid,
  session_id uuid,
  role text,
  condominium_id uuid,
  method text not null,
  path text not null,
  status integer,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists request_log_user_idx on request_log(user_id, created_at desc);
create index if not exists request_log_created_idx on request_log(created_at);

-- "Entrar com biometria" no app nativo: credencial do aparelho, separada da
-- sessão, que sobrevive ao "Sair" (que continua revogando a sessão de
-- verdade). password_fingerprint é um hash do password_hash da época da
-- ativação — qualquer troca de senha (pelo morador, pelo link de
-- recuperação ou pela administração) invalida a credencial sem precisar
-- lembrar de revogá-la em cada um desses lugares. Ver authService.ts.
create table if not exists biometric_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  password_fingerprint text not null,
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists biometric_tokens_user_idx on biometric_tokens(user_id);

create table if not exists password_reset_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists password_reset_tokens_user_idx
  on password_reset_tokens(user_id, created_at desc);
create index if not exists users_email_normalized_idx
  on users(lower(email)) where email is not null;

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid references condominiums(id) on delete cascade,
  description text not null,
  category text not null default 'geral',
  amount_cents integer not null check (amount_cents > 0),
  due_date date not null,
  status expense_status not null default 'open',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid references condominiums(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  expense_id uuid references expenses(id) on delete set null,
  amount_cents integer not null check (amount_cents > 0),
  due_date date not null,
  status invoice_status not null default 'pending_provider',
  provider text not null default 'inter',
  external_id text,
  digitable_line text,
  pdf_url text,
  barcode text,
  pix_copy_paste text,
  paid_at timestamptz,
  paid_amount_cents integer,
  batch_id uuid,
  created_at timestamptz not null default now()
);

alter table invoices add column if not exists barcode text;
alter table invoices add column if not exists pix_copy_paste text;
alter table invoices add column if not exists paid_at timestamptz;
alter table invoices add column if not exists paid_amount_cents integer;
alter table invoices add column if not exists batch_id uuid;
alter table invoices add column if not exists reference_month date;
alter table invoices add column if not exists cancellation_reason text;

-- Marca quando o lembrete de "vence em 3 dias" já foi enviado, para o job
-- diário nunca notificar o mesmo boleto duas vezes. O aviso de "venceu" não
-- precisa de marcador equivalente: a própria transição de status pending_provider/issued
-- -> overdue só acontece uma vez (idempotente pelo WHERE), então dispara a notificação nesse momento.
alter table invoices add column if not exists due_soon_notified_at timestamptz;

create table if not exists debt_agreements (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  debtor_user_id uuid not null references users(id) on delete restrict,
  unit_id uuid references units(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','sent','accepted','active','at_risk','breached','settled','rejected','expired','canceled')),
  original_total_cents integer not null check (original_total_cents > 0),
  negotiated_total_cents integer not null check (negotiated_total_cents > 0),
  down_payment_cents integer not null default 0 check (down_payment_cents >= 0),
  installment_count integer not null check (installment_count between 1 and 60),
  first_due_date date not null,
  notes text,
  valid_until date,
  sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references users(id) on delete set null,
  breached_at timestamptz,
  breach_reason text,
  settled_at timestamptz,
  canceled_all_boletos_at timestamptz,
  cancellation_reason text,
  recalculated_total_cents integer,
  days_late_at_cancellation integer,
  fine_percent_at_cancellation numeric,
  daily_interest_percent_at_cancellation numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table debt_agreements add column if not exists canceled_all_boletos_at timestamptz;
alter table debt_agreements add column if not exists cancellation_reason text;
alter table debt_agreements add column if not exists recalculated_total_cents integer;
alter table debt_agreements add column if not exists days_late_at_cancellation integer;
alter table debt_agreements add column if not exists fine_percent_at_cancellation numeric;
alter table debt_agreements add column if not exists daily_interest_percent_at_cancellation numeric;

-- Composição do acordo: dívida original − valor já pago antes de o acordo
-- entrar no sistema (paid_before_cents) − redução efetivamente negociada
-- (discount_cents) = valor em aberto, que é o negotiated_total_cents e o que
-- as parcelas somam. Antes a tela mostrava como "redução" a simples diferença
-- original − negociado, o que tratava pagamento já feito como desconto. O
-- bloco só roda uma vez: os acordos que já existiam recebem essa diferença
-- como redução, para os números continuarem fechando até serem editados.
alter table debt_agreements add column if not exists paid_before_cents integer not null default 0 check (paid_before_cents >= 0);
do $$ begin
  if not exists (
    select 1 from information_schema.columns
    where table_name='debt_agreements' and column_name='discount_cents'
  ) then
    alter table debt_agreements add column discount_cents integer not null default 0 check (discount_cents >= 0);
    update debt_agreements set discount_cents = greatest(0, original_total_cents - negotiated_total_cents);
  end if;
end $$;

create table if not exists debt_agreement_items (
  agreement_id uuid not null references debt_agreements(id) on delete cascade,
  invoice_id uuid not null references invoices(id) on delete restrict,
  principal_cents integer not null,
  fine_cents integer not null,
  interest_cents integer not null,
  frozen_total_cents integer not null,
  frozen_at date not null,
  primary key (agreement_id,invoice_id)
);

create table if not exists debt_agreement_installments (
  id uuid primary key default gen_random_uuid(),
  agreement_id uuid not null references debt_agreements(id) on delete cascade,
  installment_number integer not null,
  amount_cents integer not null check (amount_cents > 0),
  due_date date not null,
  invoice_id uuid references invoices(id) on delete set null,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  unique(agreement_id,installment_number)
);

alter table debt_agreement_installments add column if not exists cancellation_reason text;

-- Pagamento feito no boleto da parcela errada (ex.: morador pagou a parcela
-- 11/2028 em vez da 11/2026). O status de cada boleto vem do Inter e é
-- regravado a cada sincronismo, então "marcar como pago" à mão não se sustenta:
-- a correção troca qual boleto está ligado a cada parcela. A parcela devida
-- passa a apontar para o boleto pago; a parcela adiantada fica sem boleto e é
-- reemitida pelo fluxo normal de emissão, no vencimento original — o acordo
-- termina na mesma data. O boleto substituído (em aberto no banco) é retirado
-- da dívida e o síndico o cancela no Inter. Comprovante vai para o Drive do
-- condomínio.
create table if not exists debt_agreement_payment_corrections (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  agreement_id uuid not null references debt_agreements(id) on delete cascade,
  paid_invoice_id uuid not null references invoices(id) on delete restrict,
  from_installment_id uuid not null references debt_agreement_installments(id) on delete cascade,
  to_installment_id uuid not null references debt_agreement_installments(id) on delete cascade,
  from_installment_number integer not null,
  to_installment_number integer not null,
  replaced_invoice_id uuid references invoices(id) on delete set null,
  reason text not null,
  receipt_file_name text,
  receipt_mime_type text,
  receipt_file_size integer,
  receipt_drive_file_id text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists debt_agreement_payment_corrections_agreement_idx on debt_agreement_payment_corrections(agreement_id, created_at desc);

create table if not exists debt_communications (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  agreement_id uuid references debt_agreements(id) on delete set null,
  user_id uuid not null references users(id) on delete cascade,
  invoice_ids uuid[] not null default '{}',
  channel text not null check (channel in ('whatsapp','app','email')),
  message text not null,
  status text not null default 'prepared' check (status in ('prepared','sent','delivered','read','failed')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table invoices add column if not exists invoice_type text not null default 'regular';
alter table invoices add column if not exists agreement_id uuid references debt_agreements(id) on delete set null;
alter table invoices drop constraint if exists invoices_invoice_type_check;
alter table invoices add constraint invoices_invoice_type_check check (invoice_type in ('regular','agreement','legacy','infraction','reservation'));

alter table invoices add column if not exists negotiation_type text;
alter table invoices add column if not exists judicial_process_number text;
alter table invoices add column if not exists notes text;
alter table invoices drop constraint if exists invoices_negotiation_type_check;
alter table invoices add constraint invoices_negotiation_type_check check (negotiation_type is null or negotiation_type in ('private','judicial'));
create index if not exists debt_agreements_condominium_idx on debt_agreements(condominium_id,status,created_at desc);
create index if not exists debt_communications_user_idx on debt_communications(user_id,created_at desc);

-- Edição/exclusão manual de débitos e acordos (Gestão de débitos): soft-delete
-- auditável, nunca DELETE físico, para preservar rastreabilidade de dados
-- financeiros.
alter table invoices add column if not exists deleted_at timestamptz;
alter table invoices add column if not exists deleted_by uuid references users(id) on delete set null;
alter table invoices add column if not exists deletion_reason text;

-- Snapshot do detalhamento Taxa de condomínio/Taxa de melhoria calculado no
-- momento da emissão (a partir de billing_settings.condo_fee_percent /
-- improvement_fee_percent), para o card de Gestão de cobranças não depender de
-- reconsultar a configuração atual, que pode mudar depois.
alter table invoices add column if not exists condo_fee_percent numeric(5,2);
alter table invoices add column if not exists condo_fee_cents integer;
alter table invoices add column if not exists improvement_fee_percent numeric(5,2);
alter table invoices add column if not exists improvement_fee_cents integer;
-- Valor da tipologia (antes de cobranças adicionais/unit_extra_charges), para o
-- card de Gestão de cobranças poder mostrar "Valor condomínio" + "Valor
-- adicional" separados, independente de haver detalhamento percentual configurado.
alter table invoices add column if not exists condo_base_fee_cents integer;

-- Última situação crua devolvida pelo Banco Inter (A_RECEBER, ATRASADO,
-- EXPIRADO, EM_PROCESSAMENTO, ...). invoice_status é grosso demais para a tela:
-- EXPIRADO e ATRASADO viram os dois 'overdue', e o morador acabava vendo
-- "Vencido — pague este boleto" num boleto que o banco não aceita mais receber.
-- Guardar a situação original permite rotular corretamente sem inflar o enum,
-- que é usado em filtros e queries em toda a base.
alter table invoices add column if not exists provider_situation text;
alter table invoices add column if not exists provider_situation_at timestamptz;

-- Retirada manual da dívida (Gestão de cobranças). Um boleto EXPIRADO no banco
-- é impagável, mas a dívida por trás pode continuar existindo (o morador
-- simplesmente não pagou) ou já ter sido quitada por um boleto posterior que
-- consolidou o débito. O sistema não tem como distinguir os dois casos, então
-- quem decide é o síndico: ele retira o boleto da dívida com uma justificativa
-- obrigatória, e isso passa a valer em Gestão de débitos, no painel e nos
-- indicadores. O boleto continua visível e o registro é reversível — nada é
-- apagado, só deixa de contar como valor a receber.
alter table invoices add column if not exists debt_excluded_at timestamptz;
alter table invoices add column if not exists debt_excluded_by uuid references users(id) on delete set null;
alter table invoices add column if not exists debt_exclusion_reason text;
create index if not exists invoices_debt_excluded_idx on invoices(condominium_id) where debt_excluded_at is not null;

-- Backfill: a situação do banco já estava gravada em invoice_events desde
-- sempre, só não era promovida para a linha do boleto. Sem isto, um boleto
-- EXPIRADO continuaria aparecendo como "Vencido" até a próxima sincronização.
-- Idempotente: só preenche quem ainda está nulo.
update invoices i set
  provider_situation = ult.provider_status,
  provider_situation_at = ult.created_at
from (
  select distinct on (invoice_id) invoice_id, provider_status, created_at
  from invoice_events
  where provider_status is not null
  order by invoice_id, created_at desc
) ult
where ult.invoice_id = i.id and i.provider_situation is null;

-- Boletos que existem no Banco Inter mas cujo CPF do pagador não bate com
-- nenhum morador cadastrado no condomínio. A importação já os detectava, mas
-- só os mostrava numa mensagem passageira ao final de "Atualizar todos os
-- boletos" — na prática ninguém via, e boletos reais do banco ficavam
-- invisíveis no sistema por meses. Persistir permite exibi-los como pendência
-- fixa em Gestão de cobranças até que alguém cadastre o morador ou dispense o
-- aviso.
create table if not exists bank_unmatched_charges (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  external_id text not null,
  payer_document text not null,
  payer_name text,
  due_date date,
  amount_cents integer,
  provider_situation text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  dismissed_at timestamptz,
  dismissed_by uuid references users(id) on delete set null,
  unique (condominium_id, external_id)
);
create index if not exists bank_unmatched_charges_condominium_idx
  on bank_unmatched_charges(condominium_id, dismissed_at, due_date desc);

alter table debt_agreements add column if not exists deleted_at timestamptz;
alter table debt_agreements add column if not exists deleted_by uuid references users(id) on delete set null;

alter table debt_agreement_installments add column if not exists canceled_at timestamptz;
alter table debt_agreement_installments add column if not exists canceled_by uuid references users(id) on delete set null;

-- Trilha de auditoria de edições, pagamentos parciais e exclusões manuais de
-- um débito (invoice), sempre com motivo e autor.
create table if not exists invoice_adjustments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  condominium_id uuid not null references condominiums(id) on delete cascade,
  type text not null check (type in ('edit','partial_payment','delete','debt_excluded','debt_restored')),
  amount_cents integer,
  previous_amount_cents integer,
  previous_due_date date,
  previous_status invoice_status,
  reason text not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists invoice_adjustments_invoice_idx on invoice_adjustments(invoice_id, created_at desc);
-- O create table acima só vale para base nova; em base existente o check
-- antigo continua valendo, então precisa ser recriado explicitamente para
-- aceitar a retirada/devolução de boleto da dívida.
alter table invoice_adjustments drop constraint if exists invoice_adjustments_type_check;
alter table invoice_adjustments add constraint invoice_adjustments_type_check
  check (type in ('edit','partial_payment','delete','debt_excluded','debt_restored'));

create table if not exists billing_settings (
  condominium_id uuid primary key references condominiums(id) on delete cascade,
  description_template text not null default 'Taxa condominial - {tipologia}',
  receive_boleto boolean not null default true,
  receive_pix boolean not null default true,
  allow_after_due boolean not null default true,
  days_after_due integer not null default 30 check (days_after_due between 0 and 60),
  fine_type text not null default 'NONE' check (fine_type in ('NONE', 'PERCENT', 'FIXED')),
  fine_value numeric(12,2) not null default 0,
  interest_type text not null default 'NONE' check (interest_type in ('NONE', 'PERCENT_MONTH', 'FIXED')),
  interest_value numeric(12,2) not null default 0,
  discount_type text not null default 'NONE' check (discount_type in ('NONE', 'PERCENT', 'FIXED')),
  discount_value numeric(12,2) not null default 0,
  discount_days integer not null default 0 check (discount_days between 0 and 60),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Percentuais opcionais para decompor visualmente o valor da tipologia em
-- "Taxa de condomínio" + "Taxa de melhoria" nos boletos e no card de Gestão de
-- cobranças. Nunca são enviados ao Banco Inter como campo estruturado — no
-- máximo entram como texto na observação do boleto, por escolha do síndico a
-- cada emissão.
alter table billing_settings add column if not exists condo_fee_percent numeric(5,2);
alter table billing_settings add column if not exists improvement_fee_percent numeric(5,2);

create table if not exists billing_batches (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  due_date date not null,
  description text,
  status text not null default 'draft' check (status in ('draft', 'processing', 'completed', 'partial', 'canceled')),
  total_items integer not null default 0,
  total_amount_cents bigint not null default 0,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table billing_batches alter column due_date drop not null;
alter table billing_batches add column if not exists reference_month date;
alter table billing_batches add column if not exists beneficiary_name text;
alter table billing_batches add column if not exists beneficiary_document text;

alter table billing_batches drop constraint if exists billing_batches_status_check;
alter table billing_batches add constraint billing_batches_status_check
  check (status in ('draft', 'validated', 'confirmed', 'processing', 'completed', 'partial', 'canceled'));

create table if not exists billing_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing_batches(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  document text not null,
  payer_name text,
  amount_cents integer,
  due_date date,
  source_row integer,
  status text not null default 'pending' check (status in ('pending','valid','invalid','duplicate','confirmed')),
  issues jsonb not null default '[]'::jsonb,
  spreadsheet_data jsonb,
  created_at timestamptz not null default now(),
  unique(batch_id, document)
);
alter table billing_batch_items add column if not exists invoice_id uuid references invoices(id) on delete set null;
alter table billing_batch_items drop constraint if exists billing_batch_items_status_check;
alter table billing_batch_items add constraint billing_batch_items_status_check
  check (status in ('pending','valid','invalid','duplicate','confirmed','processing','issued','failed','canceled'));
-- Uma mesma competência pode ter vários lotes (inclusive emissões individuais).
-- A proteção contra cobrança duplicada permanece por pessoa em invoices_user_reference_active.
drop index if exists billing_batches_condominium_reference_active;
create index if not exists billing_batches_condominium_reference_idx
  on billing_batches(condominium_id,reference_month) where reference_month is not null;
create unique index if not exists invoices_user_reference_active
  on invoices(user_id,reference_month) where reference_month is not null and status <> 'canceled';

create table if not exists billing_audit_events (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  batch_id uuid references billing_batches(id) on delete cascade,
  actor_id uuid references users(id) on delete set null,
  event_type text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

create table if not exists person_billing_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  condominium_id uuid not null references condominiums(id) on delete cascade,
  amount_override_cents integer,
  description text,
  receive_boleto boolean not null default true,
  receive_pix boolean not null default true,
  allow_after_due boolean not null default true,
  days_after_due integer not null default 30,
  fine_type text not null default 'NONE',
  fine_value numeric(12,2) not null default 0,
  interest_type text not null default 'NONE',
  interest_value numeric(12,2) not null default 0,
  discount_type text not null default 'NONE',
  discount_value numeric(12,2) not null default 0,
  discount_days integer not null default 0,
  source text not null default 'manual',
  updated_at timestamptz not null default now()
);

create table if not exists invoice_events (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  event_type text not null,
  provider_status text,
  details jsonb,
  created_at timestamptz not null default now()
);

create index if not exists invoice_events_invoice_id_idx on invoice_events(invoice_id, created_at desc);
create unique index if not exists invoices_external_id_unique on invoices(external_id) where external_id is not null;

-- Production safety guard: once a CPF is reserved for an Inter issuance, a
-- second request is rejected even when requests arrive concurrently.
create table if not exists inter_issuance_guards (
  payer_cpf char(11) primary key,
  user_id uuid not null references users(id) on delete restrict,
  invoice_id uuid,
  reservation_key uuid,
  reserved_at timestamptz not null default now()
);
alter table inter_issuance_guards add column if not exists reservation_key uuid;

create table if not exists inter_integrations (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null unique references condominiums(id) on delete cascade,
  client_id text not null,
  client_secret text not null,
  cert_path text not null,
  key_path text not null,
  cert_passphrase text,
  base_url text not null default 'https://cdpj.partners.bancointer.com.br',
  token_path text not null default '/oauth/v2/token',
  scopes text not null default 'boleto-cobranca.write boleto-cobranca.read',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Catálogo administrável de bancos. adapter_key identifica o código que sabe
-- conversar com a API do banco; pode ficar nulo enquanto o adaptador não existe.
create table if not exists banks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  adapter_key text check (adapter_key is null or adapter_key in ('inter', 'banco_do_brasil', 'bradesco')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into banks(name,code,adapter_key) values
  ('Banco Inter','inter','inter'),
  ('Banco do Brasil','banco_do_brasil','banco_do_brasil'),
  ('Bradesco','bradesco','bradesco')
on conflict(code) do nothing;

-- Configurações bancárias são administradas independentemente dos condomínios.
-- O vínculo abaixo define qual configuração cada condomínio utiliza.
create table if not exists bank_configurations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  provider text not null check (provider in ('inter', 'banco_do_brasil', 'bradesco', 'outro')),
  client_id text,
  client_secret text,
  cert_path text,
  key_path text,
  cert_passphrase text,
  base_url text,
  token_path text,
  scopes text,
  extra_config jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table bank_configurations add column if not exists bank_id uuid references banks(id) on delete restrict;

create table if not exists condominium_bank_configurations (
  condominium_id uuid primary key references condominiums(id) on delete cascade,
  bank_configuration_id uuid not null references bank_configurations(id) on delete restrict,
  linked_by uuid references users(id) on delete set null,
  linked_at timestamptz not null default now()
);
-- Controla, por condomínio, se a busca de boletos no banco vinculado traz
-- todo o histórico ('all') ou só a partir de um mês inicial ('from_period',
-- guardado em boleto_sync_start_period como o primeiro dia do mês).
alter table condominium_bank_configurations add column if not exists
  boleto_sync_mode text not null default 'all' check (boleto_sync_mode in ('all','from_period'));
alter table condominium_bank_configurations add column if not exists
  boleto_sync_start_period date;

-- Um condomínio pode ter mais de uma integração Inter simultânea, uma por
-- finalidade (ex.: aplicação de boleto e aplicação separada só de extrato,
-- já que nem toda aplicação cadastrada no banco tem o mesmo conjunto de
-- escopos liberado). Toda linha existente vira 'boleto' pelo default, sem
-- mudar o vínculo já configurado.
alter table condominium_bank_configurations add column if not exists
  purpose text not null default 'boleto' check (purpose in ('boleto','extrato'));
do $$ begin
  if not exists (
    select 1 from information_schema.key_column_usage
    where table_name='condominium_bank_configurations' and constraint_name='condominium_bank_configurations_pkey' and column_name='purpose'
  ) then
    alter table condominium_bank_configurations drop constraint condominium_bank_configurations_pkey;
    alter table condominium_bank_configurations add primary key (condominium_id, purpose);
  end if;
end $$;

-- Preserva automaticamente as integrações Banco Inter já existentes, inclusive
-- a configuração do Templum, sem copiar ou expor segredos para o frontend.
insert into bank_configurations (
  id, name, provider, client_id, client_secret, cert_path, key_path,
  cert_passphrase, base_url, token_path, scopes, enabled, created_at, updated_at
)
select i.id, c.name || ' - Banco Inter', 'inter', i.client_id, i.client_secret,
       i.cert_path, i.key_path, i.cert_passphrase, i.base_url, i.token_path,
       i.scopes, i.enabled, i.created_at, i.updated_at
from inter_integrations i
join condominiums c on c.id = i.condominium_id
on conflict (id) do nothing;

insert into condominium_bank_configurations (condominium_id, purpose, bank_configuration_id, linked_at)
select condominium_id, 'boleto', id, updated_at from inter_integrations
on conflict (condominium_id, purpose) do nothing;

update bank_configurations bc set bank_id=b.id
from banks b where bc.bank_id is null and b.code=bc.provider;

create table if not exists device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  fcm_token text not null unique,
  platform text,
  updated_at timestamptz not null default now()
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid references condominiums(id) on delete cascade,
  title text not null,
  body text not null,
  target_role user_role,
  created_by uuid references users(id) on delete set null,
  provider_status text not null,
  created_at timestamptz not null default now()
);

create table if not exists notification_recipients (
  notification_id uuid not null references notifications(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  delivered_at timestamptz not null default now(),
  read_at timestamptz,
  primary key(notification_id,user_id)
);

alter table notifications add column if not exists audience_type text not null default 'general';
alter table notifications add column if not exists target_user_id uuid references users(id) on delete set null;
create index if not exists notification_recipients_user_idx on notification_recipients(user_id,read_at,delivered_at desc);
-- source: 'manual' = comunicado escrito pelo síndico em Comunicação;
-- 'system' (padrão) = aviso automático (boleto, acordo, nada consta...).
-- deleted_at: síndico/subsíndico excluiu o aviso — some do histórico e da
-- caixa de entrada de todos, mas a linha fica para auditoria.
alter table notifications add column if not exists source text not null default 'system';
alter table notifications add column if not exists deleted_at timestamptz;
alter table notifications add column if not exists deleted_by uuid references users(id) on delete set null;

create table if not exists resident_reports (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  created_by uuid not null references users(id) on delete cascade,
  category text not null,
  subject text not null,
  status text not null default 'open' check (status in ('open','in_progress','resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists resident_report_messages (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references resident_reports(id) on delete cascade,
  sender_id uuid not null references users(id) on delete cascade,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists resident_reports_scope_idx on resident_reports(condominium_id,created_by,updated_at desc);
create index if not exists resident_report_messages_idx on resident_report_messages(report_id,created_at);

create table if not exists accountability_reports (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  reference_month date not null,
  period_start date not null,
  period_end date not null,
  paid_units integer not null default 0 check (paid_units >= 0),
  exempt_units integer not null default 0 check (exempt_units >= 0),
  unpaid_units integer not null default 0 check (unpaid_units >= 0),
  received_amount_cents bigint not null check (received_amount_cents >= 0),
  source text not null default 'manual' check (source in ('manual','pdf')),
  source_file_name text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (condominium_id, reference_month)
);
create index if not exists accountability_reports_scope_idx
  on accountability_reports(condominium_id,reference_month desc);
alter table accountability_reports add column if not exists bank_balance_cents bigint;
alter table accountability_reports add column if not exists city text;
alter table accountability_reports add column if not exists sindico_name text;
alter table accountability_reports add column if not exists subsindico_name text;
alter table accountability_reports add column if not exists fiscal_council_1_name text;
alter table accountability_reports add column if not exists fiscal_council_2_name text;

create table if not exists accountability_expenses (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references accountability_reports(id) on delete cascade,
  provider text not null,
  purpose text not null,
  service_date date not null,
  amount_cents bigint not null check (amount_cents > 0),
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists accountability_expenses_report_idx
  on accountability_expenses(report_id,position,created_at);

create table if not exists accountability_expense_attachments (
 expense_id uuid primary key references accountability_expenses(id) on delete cascade,
 condominium_id uuid not null references condominiums(id) on delete cascade,
 reference_month date not null, file_name text not null,
 mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
 file_size integer not null check (file_size > 0 and file_size <= 10485760), content bytea not null,
 uploaded_by uuid references users(id) on delete set null, created_at timestamptz not null default now()
);
create index if not exists accountability_attachments_scope_idx on accountability_expense_attachments(condominium_id,reference_month);
alter table accountability_expense_attachments add column if not exists kind text not null default 'proof' check (kind in ('receipt','proof'));
do $$ begin
  if not exists (
    select 1 from information_schema.key_column_usage
    where table_name='accountability_expense_attachments' and constraint_name='accountability_expense_attachments_pkey' and column_name='kind'
  ) then
    alter table accountability_expense_attachments drop constraint accountability_expense_attachments_pkey;
    alter table accountability_expense_attachments add primary key (expense_id, kind);
  end if;
end $$;

create table if not exists mobile_releases (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('android','ios')),
  version text not null,
  build_number text not null,
  release_notes text,
  external_url text,
  file_path text,
  file_name text,
  file_size bigint,
  mime_type text,
  active boolean not null default true,
  published_by uuid references users(id) on delete set null,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (external_url is not null or file_path is not null)
);
create index if not exists mobile_releases_latest_idx
  on mobile_releases(platform,active,published_at desc);

-- invoices_user_reference_active originalmente bloqueava qualquer segunda
-- cobrança ativa por morador/mês, para evitar que a emissão em lote gerasse
-- mensalidade duplicada. Isso também impedia, sem querer, que uma cobrança
-- avulsa real do banco (multa, rateio, taxa extra) coexistisse com a
-- mensalidade do mesmo mês. A proteção contra duplicidade na emissão interna
-- continua válida: agora só vale para cobranças que ainda não têm
-- external_id (ou seja, ainda não confirmadas no banco). Cobranças já
-- vinculadas a um external_id são cada uma unicamente identificada pelo
-- próprio external_id (invoices_external_id_unique) e podem coexistir.
drop index if exists invoices_user_reference_active;
create unique index if not exists invoices_user_reference_active
  on invoices(user_id,reference_month) where reference_month is not null and status <> 'canceled' and external_id is null;

-- Armazenamento dos anexos da prestação de contas no Google Drive do próprio
-- condomínio (pasta compartilhada com a conta operadora), por condomínio.
-- Obrigatória desde 24/10/2026 para todo arquivo do condomínio (prestação de
-- contas, regimento, anexos de ocorrência): sem pasta, o envio é recusado. As
-- colunas `content` (bytea) só guardam o que ainda não foi migrado — ver
-- api/src/services/driveMigrationService.ts.
alter table condominiums add column if not exists google_drive_folder_id text;
alter table accountability_expense_attachments add column if not exists drive_file_id text;
alter table accountability_expense_attachments alter column content drop not null;

-- Planos de cobrança da própria plataforma aos condomínios (não confundir com
-- billing_settings, que é a cobrança do condomínio aos moradores). A métrica
-- de cobrança é o usuário ativo do condomínio, por pessoa (não por unidade
-- cadastrada); o critério exato é escolhido por plano em active_user_metric:
-- 'registered' conta todo cadastro não excluído (deleted_at is null),
-- 'login_enabled' conta só quem também tem o acesso habilitado.
create table if not exists platform_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan_type text not null check (plan_type in ('per_active_user','tiered_bracket')),
  price_per_active_user_cents integer check (price_per_active_user_cents is null or price_per_active_user_cents > 0),
  minimum_price_cents integer not null default 0 check (minimum_price_cents >= 0),
  active boolean not null default true,
  notes text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table platform_plans add column if not exists
  active_user_metric text not null default 'registered'
  check (active_user_metric in ('login_enabled','registered'));

-- Terceiro modelo de cobrança: preço base mensal cobre até
-- included_quantity usuários ativos (mesmo critério de active_user_metric
-- acima); cada usuário além disso é cobrado a overage_price_cents. Ex.:
-- "Essencial" da proposta comercial — R$99/mês, até 40 incluídos, R$5 por
-- excedente. Diferente de 'tiered_bracket' (platform_plan_tiers): lá o
-- preço muda em degraus fixos por faixa; aqui é um único preço base mais
-- uma tarifa linear sobre o excedente, sem faixas. Os três campos abaixo só
-- valem pra plan_type='included_overage' — ficam null pros outros tipos.
alter table platform_plans drop constraint if exists platform_plans_plan_type_check;
alter table platform_plans add constraint platform_plans_plan_type_check
  check (plan_type in ('per_active_user','tiered_bracket','included_overage'));
alter table platform_plans add column if not exists included_quantity integer check (included_quantity is null or included_quantity >= 0);
alter table platform_plans add column if not exists base_price_cents integer check (base_price_cents is null or base_price_cents >= 0);
alter table platform_plans add column if not exists overage_price_cents integer check (overage_price_cents is null or overage_price_cents >= 0);

create table if not exists platform_plan_tiers (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references platform_plans(id) on delete cascade,
  min_active_users integer not null check (min_active_users >= 0),
  max_active_users integer check (max_active_users is null or max_active_users >= min_active_users),
  price_cents integer not null check (price_cents > 0),
  created_at timestamptz not null default now(),
  unique (plan_id, min_active_users)
);

-- Status da assinatura do condomínio na plataforma (independe do plano
-- vinculado): condomínios suspensos/cancelados saem da receita projetada.
alter table condominiums add column if not exists platform_status text not null default 'active';
alter table condominiums drop constraint if exists condominiums_platform_status_check;
alter table condominiums add constraint condominiums_platform_status_check
  check (platform_status in ('active','suspended','canceled'));

create table if not exists condominium_plan_subscriptions (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  plan_id uuid not null references platform_plans(id) on delete restrict,
  started_at date not null default current_date,
  ended_at date,
  notes text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists condominium_plan_subscriptions_active_idx
  on condominium_plan_subscriptions(condominium_id) where ended_at is null;

-- Data em que a cobrança de fato começa a valer para esse vínculo de plano
-- (período de adaptação/carência antes disso). Default: 1 mês grátis a
-- partir do vínculo; admin geral pode sobrescrever por condomínio.
alter table condominium_plan_subscriptions add column if not exists
  billing_starts_at date not null default (current_date + interval '1 month')::date;

-- Histórico de faturas da plataforma cobradas de cada condomínio. Uma
-- linha por condomínio/mês (reference_month), gerada sob demanda quando o
-- síndico/subsíndico usa o app após a data de billing_starts_at ter
-- passado — a unique constraint evita gerar/enviar a mesma fatura duas
-- vezes no mesmo mês.
create table if not exists platform_invoices (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  plan_id uuid not null references platform_plans(id) on delete restrict,
  reference_month date not null,
  active_users integer not null,
  amount_cents integer not null,
  status text not null default 'pending' check (status in ('pending','sent','paid','canceled')),
  sent_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (condominium_id, reference_month)
);

-- Cobrança Pix da fatura via Mercado Pago (conta pessoa física do dono da
-- plataforma, sem split — o valor cai direto na conta dele). pix_payment_id
-- guarda o id da order (API de Orders, v1/orders) retornado pelo Mercado
-- Pago; o webhook usa esse id pra reconsultar o status oficial na API
-- (nunca confia no corpo do webhook em si). Sem MERCADOPAGO_ACCESS_TOKEN
-- configurado, esses campos ficam vazios e o e-mail da fatura sai só
-- informativo, como já era antes.
alter table platform_invoices add column if not exists pix_payment_id text;
alter table platform_invoices add column if not exists pix_copy_paste text;
alter table platform_invoices add column if not exists pix_qr_code_base64 text;
alter table platform_invoices add column if not exists pix_expires_at timestamptz;
-- Marca quando o e-mail de recibo (pós-pagamento) foi enviado — como a
-- conta é pessoa física, sem nota fiscal automática, esse recibo por
-- e-mail é o documento que o síndico anexa na prestação de contas.
alter table platform_invoices add column if not exists receipt_sent_at timestamptz;
-- Como o pagamento foi confirmado: 'pix_mercadopago' (webhook/reconciliação)
-- ou 'manual' (admin geral marcou como recebido no painel de Recebimentos —
-- ex.: pagou por fora). manual_note/confirmed_by registram quem e por quê.
alter table platform_invoices add column if not exists payment_method text check (payment_method is null or payment_method in ('pix_mercadopago','manual'));
alter table platform_invoices add column if not exists manual_note text;
alter table platform_invoices add column if not exists confirmed_by uuid references users(id) on delete set null;
-- Tratamento de fatura indevida (painel do admin geral): cancelamento com
-- motivo, estorno de fatura já paga (registro — o reembolso é feito no
-- Mercado Pago) e alerta de pagamento que chegou depois do cancelamento.
alter table platform_invoices drop constraint if exists platform_invoices_status_check;
alter table platform_invoices add constraint platform_invoices_status_check check (status in ('pending','sent','paid','canceled','refunded'));
alter table platform_invoices add column if not exists cancel_reason text;
alter table platform_invoices add column if not exists canceled_at timestamptz;
alter table platform_invoices add column if not exists canceled_by uuid references users(id) on delete set null;
alter table platform_invoices add column if not exists refund_note text;
alter table platform_invoices add column if not exists refunded_at timestamptz;
alter table platform_invoices add column if not exists paid_after_canceled_at timestamptz;
-- Uma fatura ABERTA por condomínio/mês (antes: uma fatura por mês, ponto).
-- Cancelada/estornada libera o mês pra reemitir uma fatura corrigida.
alter table platform_invoices drop constraint if exists platform_invoices_condominium_id_reference_month_key;
create unique index if not exists platform_invoices_open_month_idx on platform_invoices(condominium_id, reference_month) where status not in ('canceled','refunded');
-- Vencimento da fatura e marcadores dos lembretes por e-mail (cada um sai no
-- máximo uma vez por fatura, igual due_soon_notified_at em invoices).
alter table platform_invoices add column if not exists due_date date;
alter table platform_invoices add column if not exists due_soon_notified_at timestamptz;
alter table platform_invoices add column if not exists overdue_notified_at timestamptz;
-- Faturas emitidas antes de existir vencimento: 10 dias após a criação. Já
-- nascem com os lembretes marcados como enviados, pra o deploy não disparar
-- e-mail de "em atraso" retroativo pra fatura antiga.
update platform_invoices set due_date = ((created_at at time zone 'America/Sao_Paulo')::date + 10),
  due_soon_notified_at = now(), overdue_notified_at = now()
where due_date is null;

-- Política de inadimplência (platformSuspensionService.ts): 30 dias depois de
-- suspension_clock_from, com a fatura ainda em aberto, a gestão do condomínio
-- (síndico/subsíndico) fica somente leitura até o pagamento. Nas faturas
-- novas o relógio é o vencimento (gravado na criação). Nas que já existiam
-- quando a política entrou, é a data desta migração — ninguém é suspenso por
-- um atraso anterior à regra. O bloco só roda na primeira vez (quando a
-- coluna ainda não existe); rodar o schema de novo não mexe no relógio.
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = current_schema() and table_name = 'platform_invoices' and column_name = 'suspension_clock_from') then
    alter table platform_invoices add column suspension_clock_from date;
    update platform_invoices set suspension_clock_from = greatest(due_date, (now() at time zone 'America/Sao_Paulo')::date);
  end if;
end $$;
-- Último aviso de suspensão já enviado pra fatura: 0 nenhum, 1/2/3 "suspensão
-- em N dias" (7, 15 e 25 dias de atraso), 4 "gestão restrita". Volta a 0
-- quando o admin prorroga, pra os avisos saírem de novo com a data nova.
alter table platform_invoices add column if not exists overdue_reminder_stage smallint not null default 0;
-- Prorrogação da suspensão dada pelo admin geral (negociação, erro de
-- cobrança): a gestão não é restringida até esta data, inclusive.
alter table condominiums add column if not exists platform_suspension_extended_until date;
alter table condominiums add column if not exists platform_suspension_extension_note text;
alter table condominiums add column if not exists platform_suspension_extended_by uuid references users(id) on delete set null;

-- Cobranças adicionais esporádicas por unidade (ex.: tag de portaria):
-- somam à taxa condominial normal no lote mensal enquanto houver parcela
-- pendente para o mês. Vinculadas à unidade (não ao morador), porque a
-- obrigação continua na unidade mesmo se o morador mudar.
create table if not exists unit_extra_charges (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid not null references units(id) on delete cascade,
  description text not null,
  total_amount_cents integer not null check (total_amount_cents > 0),
  installment_count integer not null check (installment_count between 1 and 60),
  first_reference_month date not null,
  status text not null default 'active' check (status in ('active','finished','canceled')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists unit_extra_charge_installments (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references unit_extra_charges(id) on delete cascade,
  installment_number integer not null,
  amount_cents integer not null check (amount_cents > 0),
  reference_month date not null,
  status text not null default 'pending' check (status in ('pending','applied','canceled')),
  invoice_id uuid references invoices(id) on delete set null,
  applied_at timestamptz,
  canceled_at timestamptz,
  canceled_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (charge_id, installment_number)
);

create index if not exists unit_extra_charge_installments_lookup_idx
  on unit_extra_charge_installments(reference_month, status) where status = 'pending';
create index if not exists unit_extra_charges_unit_idx on unit_extra_charges(unit_id, status);

-- Valor manual opcional para um item de lote (usado principalmente na
-- emissão individual em Gestão de cobranças). Quando preenchido, substitui
-- por completo o cálculo padrão (tipologia + cobranças adicionais) para
-- aquele boleto — é o valor que efetivamente vai para o banco.
alter table billing_batch_items add column if not exists amount_override_cents integer;

-- Cobrança por consumo (água/gás/energia) — módulo opcional, ligado por
-- condomínio via condominium_features.consumo_individualizado. Diferente de
-- unit_extra_charges (valor fixo, N parcelas fixas), aqui o valor é
-- recalculado todo mês a partir da quantidade consumida informada pelo
-- síndico, então não há "número de parcelas" — é recorrente enquanto o
-- síndico continuar lançando.
create table if not exists condominium_utility_rates (
  condominium_id uuid not null references condominiums(id) on delete cascade,
  utility_type text not null check (utility_type in ('agua','gas','energia')),
  unit_price_cents integer not null check (unit_price_cents >= 0),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (condominium_id, utility_type)
);

-- Um lançamento por unidade/tipo/mês. unit_price_cents fica congelado no
-- momento do lançamento (não muda retroativamente se a tarifa for
-- atualizada depois). Ciclo de vida do status espelha
-- unit_extra_charge_installments: pending -> applied quando entra num
-- boleto emitido (invoice_id/applied_at preenchidos).
create table if not exists unit_consumption_charges (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid not null references units(id) on delete cascade,
  utility_type text not null check (utility_type in ('agua','gas','energia')),
  reference_month date not null,
  quantity numeric(12,3) not null check (quantity >= 0),
  unit_price_cents integer not null,
  amount_cents integer not null,
  status text not null default 'pending' check (status in ('pending','applied','canceled')),
  invoice_id uuid references invoices(id) on delete set null,
  applied_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (unit_id, utility_type, reference_month)
);
create index if not exists unit_consumption_charges_condo_reference_idx
  on unit_consumption_charges(condominium_id, reference_month);
create index if not exists unit_consumption_charges_lookup_idx
  on unit_consumption_charges(reference_month, status) where status = 'pending';

-- Log de auditoria de ações de síndico/subsíndico, visível só para
-- admin_geral, navegável por condomínio. actor_role/actor_name ficam
-- congelados no momento da ação (não via join), para o registro
-- continuar legível mesmo se a pessoa for excluída ou renomeada depois.
create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  actor_id uuid references users(id) on delete set null,
  actor_role text not null,
  actor_name text not null,
  feature text not null check (feature in (
    'pessoas','tipologias','blocos_unidades','prestacao_contas',
    'gestao_cobrancas','gestao_debitos','historico_acordos',
    'config_enviar_cobrancas','cobrancas_adicionais','consumo_individualizado',
    'enquetes','reserva_espacos',
    'regimento','ocorrencias','notificacoes_infracao','suporte_admin'
  )),
  action text not null,
  entity_id text,
  description text not null,
  details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_condominium_idx on audit_log(condominium_id, created_at desc);
alter table audit_log add column if not exists ip_address text;
alter table audit_log add column if not exists user_agent text;
create index if not exists audit_log_feature_idx on audit_log(condominium_id, feature, created_at desc);

-- audit_log já existe em bancos antigos — "create table if not exists" acima
-- não reaplica a lista de features numa tabela pré-existente, então o
-- constraint precisa ser recriado explicitamente sempre que uma feature nova é adicionada.
alter table audit_log drop constraint if exists audit_log_feature_check;
alter table audit_log add constraint audit_log_feature_check check (feature in (
  'pessoas','tipologias','blocos_unidades','prestacao_contas',
  'gestao_cobrancas','gestao_debitos','historico_acordos',
  'config_enviar_cobrancas','cobrancas_adicionais','consumo_individualizado',
  'enquetes','reserva_espacos',
  'regimento','ocorrencias','notificacoes_infracao','suporte_admin','portaria'
));

-- ============================================================
-- Regimento interno / Livro de Ocorrências / Notificação de Infração.
--
-- Feature de plataforma: cada condomínio configura seu próprio regimento em
-- regulation_articles (multa, prazo, juros, correção, reincidência), sempre
-- isolado por condominium_id. infraction_notices congela (article_snapshot)
-- os parâmetros do artigo e a taxa condominial vigentes no instante da
-- emissão — edições posteriores no artigo nunca afetam notificações já
-- emitidas, só as futuras.
-- ============================================================
create table if not exists regulation_articles (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  article_number text not null,
  description text not null,
  base_fine_percent numeric not null check (base_fine_percent >= 0),
  payment_deadline_days integer not null check (payment_deadline_days > 0),
  late_interest_percent_month numeric not null default 0 check (late_interest_percent_month >= 0),
  monetary_correction_index text not null default 'FIXED' check (monetary_correction_index in ('IGPM','INPC','FIXED')),
  fixed_monthly_correction_percent numeric check (fixed_monthly_correction_percent >= 0),
  reiteration_daily_percent numeric not null default 0 check (reiteration_daily_percent >= 0),
  acknowledgment_tolerance_days integer check (acknowledgment_tolerance_days is null or acknowledgment_tolerance_days >= 0),
  active boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint regulation_articles_fixed_index_chk
    check (monetary_correction_index <> 'FIXED' or fixed_monthly_correction_percent is not null)
);
create index if not exists regulation_articles_condo_idx on regulation_articles(condominium_id, active, article_number);

-- PDF do regimento interno, um por condomínio. Mesmo armazenamento dos anexos
-- da prestação de contas: no Google Drive do condomínio quando há pasta
-- configurada (drive_file_id), senão inline (content). Qualquer usuário do
-- condomínio pode abrir; só síndico/subsíndico enviam, substituem ou excluem.
create table if not exists regulation_documents (
  condominium_id uuid primary key references condominiums(id) on delete cascade,
  file_name text not null,
  file_size integer not null check (file_size > 0 and file_size <= 20971520),
  content bytea,
  drive_file_id text,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists occurrences (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid references units(id) on delete set null,
  related_unit_id uuid references units(id) on delete set null,
  reported_by uuid not null references users(id) on delete cascade,
  category text not null check (category in ('barulho','dano','manutencao','seguranca','conduta','outros')),
  description text not null,
  status text not null default 'aberta' check (status in ('aberta','em_analise','respondida','resolvida','arquivada')),
  resolved_by uuid references users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists occurrences_condo_idx on occurrences(condominium_id, status, created_at desc);

create table if not exists occurrence_updates (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null references occurrences(id) on delete cascade,
  author_id uuid not null references users(id) on delete cascade,
  message text not null,
  created_at timestamptz not null default now()
);
create index if not exists occurrence_updates_idx on occurrence_updates(occurrence_id, created_at);

-- Anexos livres (N por ocorrência) — mesmo padrão dual de storage (bytea
-- inline OU Google Drive) usado em accountability_expense_attachments, sem
-- coluna "kind" (aqui não há slots fixos).
create table if not exists occurrence_attachments (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null references occurrences(id) on delete cascade,
  condominium_id uuid not null references condominiums(id) on delete cascade,
  file_name text not null,
  mime_type text not null,
  file_size integer not null,
  content bytea,
  drive_file_id text,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists occurrence_attachments_idx on occurrence_attachments(occurrence_id, created_at);

create table if not exists infraction_notices (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid not null references units(id) on delete restrict,
  article_id uuid not null references regulation_articles(id) on delete restrict,
  occurrence_id uuid references occurrences(id) on delete set null,
  issued_by uuid not null references users(id) on delete set null,
  description text not null,
  is_recurrence boolean not null default false,
  previous_notice_id uuid references infraction_notices(id) on delete set null,
  -- Snapshot imutável dos parâmetros do artigo e da taxa condominial vigente
  -- no instante da emissão. Nunca é reescrito após a criação da linha — é o
  -- que garante que editar o artigo depois não altera notificações já emitidas.
  article_snapshot jsonb not null,
  taxa_condominial_cents_snapshot integer not null check (taxa_condominial_cents_snapshot > 0),
  base_fine_amount_cents integer not null,
  final_fine_amount_cents integer,
  sent_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_auto boolean not null default false,
  due_date date,
  ongoing_since date,
  ceased_at date,
  status text not null default 'rascunho'
    check (status in ('rascunho','enviada','em_defesa','confirmada','paga','cancelada')),
  defense_text text,
  defense_submitted_at timestamptz,
  cancellation_reason text,
  billing_charge_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists infraction_notices_condo_idx on infraction_notices(condominium_id, status, created_at desc);
create index if not exists infraction_notices_unit_article_idx on infraction_notices(condominium_id, unit_id, article_id, status);

alter table invoices add column if not exists infraction_notice_id uuid references infraction_notices(id) on delete set null;
alter table invoices drop constraint if exists invoices_invoice_type_check;
alter table invoices add constraint invoices_invoice_type_check check (invoice_type in ('regular','agreement','legacy','infraction','reservation'));

alter table infraction_notices drop constraint if exists infraction_notices_billing_charge_fk;
alter table infraction_notices add constraint infraction_notices_billing_charge_fk
  foreign key (billing_charge_id) references invoices(id) on delete set null;

-- Índices econômicos (IGPM/INPC) — plataforma inteira, mantidos manualmente
-- pelo admin_geral, mês a mês. Nunca um valor fixo no código: se o mês
-- necessário não estiver cadastrado, a confirmação da notificação bloqueia
-- em vez de assumir 0%.
create table if not exists economic_indexes (
  id uuid primary key default gen_random_uuid(),
  index_name text not null check (index_name in ('IGPM','INPC')),
  reference_month date not null,
  monthly_percent numeric not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (index_name, reference_month)
);

-- Controle de funcionalidades por condomínio, configurado pelo admin_geral.
-- Um condomínio sem linha nesta tabela tem tudo ativo por padrão — nunca é
-- inserida uma linha default na migração, só quando o admin_geral mexe pela
-- primeira vez nas funcionalidades daquele condomínio (upsert).
create table if not exists condominium_features (
  condominium_id uuid primary key references condominiums(id) on delete cascade,
  pessoas boolean not null default true,
  tipologias boolean not null default true,
  blocos_unidades boolean not null default true,
  prestacao_contas boolean not null default true,
  gestao_cobrancas boolean not null default true,
  gestao_debitos boolean not null default true,
  historico_acordos boolean not null default true,
  config_enviar_cobrancas boolean not null default true,
  cobrancas_adicionais boolean not null default true,
  painel boolean not null default true,
  indicadores_boletos boolean not null default true,
  avisos_comunicacao boolean not null default true,
  relatos_solicitacoes boolean not null default true,
  enquetes boolean not null default false,
  reserva_espacos boolean not null default false,
  regimento_ocorrencias boolean not null default true,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table condominium_features add column if not exists enquetes boolean not null default true;
alter table condominium_features add column if not exists reserva_espacos boolean not null default true;
alter table condominium_features alter column enquetes set default false;
alter table condominium_features alter column reserva_espacos set default false;
-- Painel financeiro e Indicadores de boletos passaram a ser ligáveis por
-- condomínio. `default true` no add column mantém quem já usava as telas
-- vendo elas normalmente — o admin_geral desliga depois se quiser.
alter table condominium_features add column if not exists painel boolean not null default true;
alter table condominium_features add column if not exists indicadores_boletos boolean not null default true;
alter table condominium_features add column if not exists nada_consta boolean not null default true;
-- Cobrança por consumo é um módulo novo e opcional: default false preserva o
-- comportamento de 100% dos condomínios existentes (inclusive os sem linha
-- nesta tabela, que resolvem features ausentes como "ativo" — aqui o default
-- da coluna evita isso).
alter table condominium_features add column if not exists consumo_individualizado boolean not null default false;
alter table condominium_features add column if not exists painel_usuarios boolean not null default true;

-- Nada consta / Declaração de quitação condominial.
--
-- O morador solicita, o sistema confere as três fontes de débito (boletos,
-- acordos/débitos antigos e cobranças adicionais) e o síndico/subsíndico
-- emite. Os dados de quem emitiu, de quem recebeu e do condomínio ficam
-- congelados na própria linha (snapshot): o documento vale como declaração
-- na data em que foi emitido, então não pode mudar se a pessoa for
-- renomeada, trocar de unidade ou sair do condomínio depois.
--
-- `verification_code` é o código verificador impresso no documento; a
-- página pública /clearances/verify/:code confirma autenticidade sem
-- exigir login. `document_hash` é o SHA-256 do conteúdo declarado, pra
-- detectar adulteração de um PDF que circule por aí.
create table if not exists clearance_certificates (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid references units(id) on delete set null,
  requested_by uuid not null references users(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','issued','refused')),
  -- snapshots do momento da emissão
  requester_name text not null,
  requester_cpf text,
  unit_label text,
  condominium_name text not null,
  condominium_address text,
  condominium_cnpj text,
  issued_by uuid references users(id) on delete set null,
  issuer_name text,
  issuer_cpf text,
  issuer_role text,
  issued_at timestamptz,
  verification_code text unique,
  document_hash text,
  -- o que a verificação encontrou (bloqueios e pendências informativas)
  debt_snapshot jsonb,
  refusal_reason text,
  created_at timestamptz not null default now()
);
create index if not exists clearance_certificates_condominium_idx on clearance_certificates(condominium_id, created_at desc);
create index if not exists clearance_certificates_requester_idx on clearance_certificates(requested_by, created_at desc);

-- Conselho Fiscal: opcional por condomínio (feature `conselho_fiscal`, ver
-- condominium_features abaixo). Quando ligado, o síndico/subsíndico indica
-- quem ocupa os dois assentos entre os moradores (proprietário/inquilino) já
-- cadastrados no condomínio — não é um `role` novo, só uma referência direta
-- a `users.id`, no mesmo espírito de `accountability_reports.created_by`.
alter table condominiums add column if not exists fiscal_council_1_user_id uuid references users(id) on delete set null;
alter table condominiums add column if not exists fiscal_council_2_user_id uuid references users(id) on delete set null;
-- Desligada por padrão (inclusive para condomínios sem linha em
-- condominium_features, que resolvem as demais features como "ativo" — aqui
-- o default da coluna evita isso de propósito): é um módulo novo e opcional,
-- só deve aparecer depois que o admin_geral ligar explicitamente.
alter table condominium_features add column if not exists conselho_fiscal boolean not null default false;

-- Homologação da prestação de contas: cada "assento" (síndico, subsíndico e,
-- quando o Conselho Fiscal está ligado, conselho_fiscal_1/2) pode homologar
-- e/ou deixar uma consideração em texto sobre um relatório específico.
-- `seat` (não `user_id` sozinho) é o que garante 1 linha por assento por
-- relatório, mesmo que a pessoa que ocupa o assento mude de um mês para o
-- outro — quem homologou de fato fica registrado em `user_id`. Homologar não
-- bloqueia nada: é só um registro de aprovação/opinião ao lado do relatório
-- (que continua sempre visível a todos, como já era antes desta tabela).
create table if not exists accountability_report_approvals (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references accountability_reports(id) on delete cascade,
  seat text not null check (seat in ('sindico','subsindico','conselho_fiscal_1','conselho_fiscal_2')),
  user_id uuid references users(id) on delete set null,
  approved boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (report_id, seat)
);
create index if not exists accountability_report_approvals_report_idx on accountability_report_approvals(report_id);

-- Extrato bancário do mês da prestação de contas — obrigatório para salvar
-- uma prestação nova (a partir de 30/09/2026; as antigas aparecem como
-- "extrato pendente"). Um por relatório. Mesmo armazenamento dos anexos de
-- despesa: inline (content) ou no Google Drive do condomínio (drive_file_id).
-- Visível só para síndico, subsíndico e Conselho Fiscal 1/2 — nunca para os
-- demais moradores (ver GET /accountability/:id/statement).
-- source: 'bank' = buscado pela integração bancária (Inter); 'upload' =
-- arquivo enviado pelo síndico.
create table if not exists accountability_report_statements (
  report_id uuid primary key references accountability_reports(id) on delete cascade,
  condominium_id uuid not null references condominiums(id) on delete cascade,
  reference_month date not null,
  file_name text not null,
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size integer not null check (file_size > 0 and file_size <= 10485760),
  content bytea,
  drive_file_id text,
  source text not null default 'upload' check (source in ('bank','upload')),
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Perguntas deixadas por visitantes nas "Pílulas do Condomínio" da landing
-- (POST /pills/questions, rota pública). Servem de pauta para novas pílulas;
-- o e-mail é opcional e só existe para avisar quem perguntou.
create table if not exists pill_questions (
  id uuid primary key default gen_random_uuid(),
  question text not null check (char_length(question) between 10 and 1000),
  email text,
  created_at timestamptz not null default now()
);

-- Proprietário que não mora na unidade ("Quem mora de fato na unidade?" =
-- outra pessoa, users.unit_rented_to_tenant) deixa de ser morador: passa a
-- só acompanhar a unidade pela posse (unit_ownerships) — vê os débitos e
-- boletos de quem paga, recebe avisos e vota em enquetes, mas não é
-- morador, representante nem responsável financeiro (2026-10-19). Os dois
-- comandos abaixo convertem quem já estava cadastrado assim; são
-- idempotentes e não tocam em quem mora na própria unidade.
insert into unit_ownerships (unit_id, owner_user_id)
select u.unit_id, u.id from users u
where u.role = 'proprietario' and u.unit_rented_to_tenant and u.unit_id is not null and u.deleted_at is null
  and not exists (select 1 from unit_ownerships ow where ow.unit_id = u.unit_id and ow.owner_user_id = u.id and ow.ended_at is null);

-- Encerra a moradia desses proprietários. A marca is_representative fica na
-- linha encerrada (os índices só olham moradias ativas) para o comando
-- seguinte saber em quais unidades ele era o representante.
update unit_occupancies uo set ended_at = current_date, is_financial_responsible = false
from users u
where u.id = uo.user_id and uo.ended_at is null and uo.unit_id = u.unit_id
  and u.role = 'proprietario' and u.unit_rented_to_tenant and u.deleted_at is null;

-- Unidade que ficou sem representante porque ele era um desses proprietários:
-- a representação passa ao morador restante vinculado mais recentemente
-- (mesma regra de PUT /users/:id). Unidades sem esse caso não são tocadas.
update unit_occupancies o set is_representative = true
where o.id in (
  select distinct on (x.unit_id) x.id from unit_occupancies x
  where x.ended_at is null
    and not exists (select 1 from unit_occupancies r where r.unit_id = x.unit_id and r.ended_at is null and r.is_representative)
    and exists (select 1 from unit_occupancies e join users u on u.id = e.user_id
                where e.unit_id = x.unit_id and e.ended_at is not null and e.is_representative
                  and u.role = 'proprietario' and u.unit_rented_to_tenant)
  order by x.unit_id, x.started_at desc
);

-- Índices de desempenho (24/10/2026). Levantados em pg_stat_user_tables da
-- produção: colunas filtradas em quase toda tela que não tinham índice. Com o
-- volume atual o Postgres ainda prefere varrer tabelas pequenas; estes índices
-- são para o crescimento (mais condomínios, mais boletos, mais sessões).
create index if not exists invoices_condominium_due_idx on invoices(condominium_id, due_date desc) where deleted_at is null;
create index if not exists invoices_user_idx on invoices(user_id) where deleted_at is null;
create index if not exists invoices_issued_due_idx on invoices(due_date) where status = 'issued' and deleted_at is null;
create index if not exists users_condominium_idx on users(condominium_id) where deleted_at is null;
create index if not exists users_unit_idx on users(unit_id) where unit_id is not null;
create index if not exists unit_occupancies_user_active_idx on unit_occupancies(user_id) where ended_at is null;
create index if not exists unit_extra_charge_installments_invoice_idx on unit_extra_charge_installments(invoice_id) where invoice_id is not null;
create index if not exists unit_consumption_charges_invoice_idx on unit_consumption_charges(invoice_id) where invoice_id is not null;
create index if not exists notifications_condominium_idx on notifications(condominium_id, created_at desc);
-- "Logou no sistema" (condominiumRoutes) pergunta se existe QUALQUER sessão
-- do usuário, ativa ou não — o índice parcial de sessões ativas não cobre.
create index if not exists refresh_tokens_user_idx on refresh_tokens(user_id);
create index if not exists refresh_tokens_replaced_by_idx on refresh_tokens(replaced_by) where replaced_by is not null;

-- "Ver como este usuário" (Suporte, só admin_geral, 12/11/2026): o admin vê o
-- app exatamente como um morador, SOMENTE LEITURA (middleware/auth.ts recusa
-- qualquer escrita). Cada linha é uma visualização: quem, sobre quem, por quê
-- e quando terminou. O token não tem refresh; vale até expires_at ou até
-- ended_at ser preenchido ("Sair da visualização").
create table if not exists view_as_sessions (
  id uuid primary key,
  admin_user_id uuid not null references users(id) on delete cascade,
  target_user_id uuid not null references users(id) on delete cascade,
  condominium_id uuid references condominiums(id) on delete cascade,
  reason text not null,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  ip_address text,
  user_agent text
);
create index if not exists view_as_sessions_admin_idx on view_as_sessions(admin_user_id, started_at desc);
create index if not exists view_as_sessions_target_idx on view_as_sessions(target_user_id, started_at desc);

-- Acesso emitido pela administração (12/11/2026, credentialService.ts): link
-- de uso único por e-mail ou senha temporária ALEATÓRIA, as duas com prazo.
-- Antes a senha inicial era calculada do CPF/unidade e não vencia nunca.
-- O login recusa senha temporária vencida (must_change_password + prazo).
alter table users add column if not exists temporary_password_expires_at timestamptz;
-- Contas que ainda estão na senha calculada antiga (nunca trocaram): 7 dias
-- de carência a partir da primeira migração. Só pega quem está sem prazo, então
-- rodar o schema de novo não estende nem encurta nada.
update users set temporary_password_expires_at = now() + interval '7 days'
 where must_change_password and temporary_password_expires_at is null and deleted_at is null;

-- Bloqueio por conta no login (loginLockoutService.ts). Antes ficava em
-- memória e zerava a cada deploy.
create table if not exists login_failures (
  identifier text primary key,
  failures integer not null default 0,
  window_reset_at timestamptz not null,
  locked_until timestamptz
);

-- Google Drive na conta do PRÓPRIO condomínio (desde 03/12/2026). No Drive
-- comum, quem envia o arquivo é o dono dele: enviar com a conta da plataforma
-- (laremdia.condominio@gmail.com) para uma pasta compartilhada deixava a
-- plataforma como dona e pagadora do espaço de todos os documentos. Agora cada
-- condomínio conecta a própria conta Google (OAuth, escopo drive.file — o
-- sistema só enxerga o que ele mesmo criou), o sistema cria nela a pasta
-- "Lar em Dia - <condomínio>" e todo arquivo é criado com essa conta.
-- drive_refresh_token_enc: refresh token cifrado (AES-256-GCM, ver
-- driveTokenCrypto.ts). google_drive_folder_id fica só como referência da
-- pasta antiga (arquivos da plataforma ainda não migrados).
alter table condominiums add column if not exists drive_refresh_token_enc text;
alter table condominiums add column if not exists drive_account_email text;
alter table condominiums add column if not exists drive_folder_id text;
alter table condominiums add column if not exists drive_connected_at timestamptz;
alter table condominiums add column if not exists drive_connected_by uuid references users(id) on delete set null;

-- true = o arquivo foi criado com a conta do condomínio. false com
-- drive_file_id preenchido = arquivo antigo, criado pela conta da plataforma,
-- que a migração (driveMigrationService) ainda vai copiar para o condomínio e
-- apagar da plataforma.
alter table accountability_expense_attachments add column if not exists drive_condo_owned boolean not null default false;
alter table accountability_report_statements add column if not exists drive_condo_owned boolean not null default false;
alter table occurrence_attachments add column if not exists drive_condo_owned boolean not null default false;
alter table regulation_documents add column if not exists drive_condo_owned boolean not null default false;
alter table debt_agreement_payment_corrections add column if not exists drive_condo_owned boolean not null default false;

-- Comprovantes do mês (desde 03/12/2026): nota fiscal, recibo, comprovante de
-- pagamento etc. guardados pelo síndico/subsíndico NA HORA em que chegam, para
-- montar a prestação de contas no fim do mês sem redigitar. O arquivo vai para
-- o Drive do condomínio (Prestação de contas/AAAA-MM). Enquanto expense_id é
-- nulo o comprovante está "aguardando prestação" e só a gestão vê; ao entrar
-- numa despesa ele vira o anexo dela (accountability_expense_attachments
-- aponta para o MESMO arquivo do Drive) e segue a visibilidade dos anexos.
-- Despesa ou prestação excluída: on delete set null devolve o comprovante para
-- "aguardando".
create table if not exists accountability_documents (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  doc_type text not null check (doc_type in ('nota_fiscal','recibo','comprovante_pagamento','orcamento','outro')),
  document_date date not null,
  reference_month date not null,
  provider text not null,
  provider_document text,
  amount_cents bigint not null check (amount_cents > 0),
  description text,
  file_name text not null,
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size integer not null check (file_size > 0 and file_size <= 10485760),
  drive_file_id text not null,
  expense_id uuid references accountability_expenses(id) on delete set null,
  attachment_kind text check (attachment_kind in ('receipt','proof')),
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists accountability_documents_month_idx on accountability_documents(condominium_id, reference_month desc, document_date);
create index if not exists accountability_documents_expense_idx on accountability_documents(expense_id) where expense_id is not null;
create index if not exists accountability_documents_drive_idx on accountability_documents(drive_file_id);

-- Taxa de reserva de espaço (18/12/2026). Configurada por espaço pelo
-- síndico/subsíndico. O boleto (Inter) é gerado na APROVAÇÃO e vence sempre
-- 10 dias antes da data da reserva, sem multa nem juros. fee_required: a
-- reserva só fica "Confirmada" depois do pagamento. fee_auto_cancel: se não
-- pagar, o job diário cancela a reserva (e o boleto no Inter) fee_cancel_days_before
-- dias antes da data — no máximo 8, para sobrar a folga de compensação do
-- boleto pago no dia do vencimento. Sem cancelamento automático o sistema só
-- avisa e o síndico decide.
alter table reservable_spaces add column if not exists fee_cents integer check (fee_cents is null or fee_cents > 0);
alter table reservable_spaces add column if not exists fee_description text;
alter table reservable_spaces add column if not exists fee_required boolean not null default false;
alter table reservable_spaces add column if not exists fee_auto_cancel boolean not null default false;
alter table reservable_spaces add column if not exists fee_cancel_days_before integer check (fee_cancel_days_before is null or fee_cancel_days_before between 1 and 8);
-- A reserva guarda uma cópia da regra do momento do pedido: mudar a taxa do
-- espaço depois não altera o que já foi solicitado.
alter table space_reservations add column if not exists fee_cents integer check (fee_cents is null or fee_cents > 0);
alter table space_reservations add column if not exists fee_description text;
alter table space_reservations add column if not exists fee_required boolean not null default false;
alter table space_reservations add column if not exists fee_auto_cancel boolean not null default false;
alter table space_reservations add column if not exists fee_cancel_days_before integer;
alter table space_reservations add column if not exists invoice_id uuid references invoices(id) on delete set null;
alter table space_reservations add column if not exists cancellation_reason text;
alter table space_reservations add column if not exists fee_overdue_notified_at timestamptz;
alter table space_reservations add column if not exists fee_paid_notified_at timestamptz;
create index if not exists space_reservations_invoice_idx on space_reservations(invoice_id) where invoice_id is not null;
alter table invoices add column if not exists space_reservation_id uuid references space_reservations(id) on delete set null;
-- ATENÇÃO: este arquivo roda inteiro a cada migração, então as TRÊS
-- definições de invoices_invoice_type_check (aqui e nas linhas ~599 e ~1528)
-- precisam ter a mesma lista completa. Uma lista antiga sem 'reservation'
-- quebrava a migração assim que existisse um boleto de taxa de reserva.
alter table invoices drop constraint if exists invoices_invoice_type_check;
alter table invoices add constraint invoices_invoice_type_check check (invoice_type in ('regular','agreement','legacy','infraction','reservation'));

-- Portaria (18/12/2026): perfil porteiro (só na web), módulo ligável por
-- condomínio e registro de encomendas. O porteiro é cadastrado pelo
-- síndico/subsíndico na própria tela da Portaria (sem CPF nem unidade) e só
-- vê: as reservas aprovadas de hoje/da semana (sem valores) e as encomendas.
-- O valor novo do enum não é usado em nenhum outro comando deste arquivo:
-- valor adicionado com ALTER TYPE só pode ser usado depois do commit.
do $$
begin
  if not exists (select 1 from pg_enum where enumlabel = 'porteiro' and enumtypid = 'user_role'::regtype) then
    alter type user_role add value 'porteiro';
  end if;
end $$;
alter table condominium_features add column if not exists portaria boolean not null default false;

-- Encomenda recebida na portaria para uma unidade. Os moradores da unidade
-- (unit_occupancies em aberto) são avisados por push, no app e por e-mail.
create table if not exists portaria_packages (
  id uuid primary key default gen_random_uuid(),
  condominium_id uuid not null references condominiums(id) on delete cascade,
  unit_id uuid not null references units(id) on delete restrict,
  description text not null,
  carrier text,
  recipient_name text,
  status text not null default 'aguardando_retirada' check (status in ('aguardando_retirada','retirada','cancelada')),
  received_by uuid references users(id) on delete set null,
  received_at timestamptz not null default now(),
  notified_count integer not null default 0,
  picked_up_at timestamptz,
  picked_up_by_name text,
  delivered_by uuid references users(id) on delete set null,
  cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists portaria_packages_condo_status_idx on portaria_packages(condominium_id, status, received_at desc);
create index if not exists portaria_packages_unit_idx on portaria_packages(unit_id, received_at desc);
