-- Migração de produção de 18/12/2026: taxa de reserva de espaço + Portaria.
-- Rodar no painel do Railway (Postgres > Query) ANTES de publicar a API nova.
-- Idempotente: pode rodar mais de uma vez sem efeito colateral. Nada é
-- apagado: só colunas/tabela novas, um valor novo no perfil (porteiro) e duas
-- regras de verificação recriadas com a lista ampliada.
-- É o mesmo conteúdo que foi acrescentado ao schema.sql (que continua sendo
-- aplicado inteiro pelo passo 3 do runbook).

-- Auditoria: aceita a funcionalidade 'portaria'.
alter table audit_log drop constraint if exists audit_log_feature_check;
alter table audit_log add constraint audit_log_feature_check check (feature in (
  'pessoas','tipologias','blocos_unidades','prestacao_contas',
  'gestao_cobrancas','gestao_debitos','historico_acordos',
  'config_enviar_cobrancas','cobrancas_adicionais','consumo_individualizado',
  'enquetes','reserva_espacos',
  'regimento','ocorrencias','notificacoes_infracao','suporte_admin','portaria'
));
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
