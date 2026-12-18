// Taxa de reserva de espaço (18/12/2026).
//
// Regras combinadas com o síndico (produto):
//   - A taxa é configurada por espaço: valor, descrição curta (vai no boleto),
//     se o pagamento é obrigatório para confirmar a reserva, se cancela
//     automaticamente quando não for pago e quantos dias antes cancela.
//   - O boleto é gerado na APROVAÇÃO e vence SEMPRE 10 dias antes da data da
//     reserva, sem multa nem juros (o atraso é tratado pelo cancelamento).
//   - Pedido (ou aprovação) com menos de 10 dias de antecedência é bloqueado.
//   - Pagamento obrigatório: a reserva fica "Aprovada — aguardando pagamento"
//     (o horário fica segurado) e vira "Confirmada" quando o banco confirma.
//   - Não pagou: avisa morador e síndico/subsíndico. Com cancelamento
//     automático, o job cancela a reserva e o boleto no Inter; sem ele, o
//     síndico decide (mesma linha dos acordos: o sistema não rompe sozinho).
//   - Taxa não obrigatória e não paga vira dívida comum (Gestão de débitos),
//     sem multa nem juros.
//   - Morador cancela depois de pagar: o reembolso é manual, fora do sistema;
//     o síndico é avisado de que houve pagamento.
import { query, withTransaction } from '../db';
import { addDays, latestChargeableDueDate, todayInSaoPaulo } from '../utils/businessDays';
import { CONDOMINIUM_TIME_ZONE } from './timezone';
import { cancelInterBoleto, type InterIntegrationConfig } from './interService';
import { notifyUsers } from './notificationService';
import { sendReservationCanceledForNonPaymentEmail, sendReservationFeeDueSoonEmail, sendReservationFeePendingEmail } from './emailService';
import type { BankInvoiceRef, BankSync } from './invoiceReminderService';

export const FEE_DUE_DAYS_BEFORE = 10;
// O boleto pago no dia do vencimento compensa no dia útil seguinte: cancelar a
// menos de 2 dias do vencimento poderia cancelar uma reserva já paga.
export const MAX_CANCEL_DAYS_BEFORE = FEE_DUE_DAYS_BEFORE - 2;
export const MAX_FEE_DESCRIPTION = 55;
const MIN_FEE_CENTS = 100;
const MAX_FEE_CENTS = 10_000_000;
const BANK_CONFIRMATION_WINDOW = '15 minutes';

export const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const brDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const isoOf = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);

// Dia civil (AAAA-MM-DD) da reserva no fuso do condomínio.
export const reservationLocalDate = (startsAt: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: CONDOMINIUM_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(startsAt);
export const feeDueDate = (startsAt: Date) => addDays(reservationLocalDate(startsAt), -FEE_DUE_DAYS_BEFORE);
export const feeCancelDate = (startsAt: Date, cancelDaysBefore: number) => addDays(reservationLocalDate(startsAt), -cancelDaysBefore);

// Antecedência mínima: o boleto precisa poder vencer hoje ou depois.
export const feeLeadTimeError = (feeCents: number | null | undefined, startsAt: Date, today = todayInSaoPaulo()) => {
  if (!feeCents) return null;
  if (feeDueDate(startsAt) >= today) return null;
  return `Este espaço tem taxa de reserva de ${money(feeCents)}, e o boleto vence ${FEE_DUE_DAYS_BEFORE} dias antes da data. Por isso a reserva precisa ser feita com pelo menos ${FEE_DUE_DAYS_BEFORE} dias de antecedência.`;
};

// Texto do boleto (mensagem.linha1 do Inter, até 78 caracteres).
export const feeBoletoDescription = (description: string, startsAt: Date) =>
  `${description.trim()} - reserva ${brDate(reservationLocalDate(startsAt))}`.slice(0, 78);

export type SpaceFeeConfig = { feeCents: number | null; feeDescription: string | null; feeRequired: boolean; feeAutoCancel: boolean; feeCancelDaysBefore: number | null };

// Valida o corpo do PATCH /spaces/:id/fee. feeCents null = espaço gratuito.
export const parseSpaceFee = (body: any): SpaceFeeConfig | { error: string } => {
  if (body?.feeCents === null || body?.feeCents === undefined || body?.feeCents === '' || body?.feeCents === 0) {
    return { feeCents: null, feeDescription: null, feeRequired: false, feeAutoCancel: false, feeCancelDaysBefore: null };
  }
  const feeCents = Number(body.feeCents);
  if (!Number.isInteger(feeCents) || feeCents < MIN_FEE_CENTS || feeCents > MAX_FEE_CENTS) return { error: 'Informe o valor da taxa entre R$ 1,00 e R$ 100.000,00.' };
  const feeDescription = String(body.feeDescription ?? '').trim().replace(/\s+/g, ' ');
  if (feeDescription.length < 3 || feeDescription.length > MAX_FEE_DESCRIPTION) return { error: `Informe o que a taxa representa (3 a ${MAX_FEE_DESCRIPTION} caracteres). Esse texto vai no boleto.` };
  if (typeof body.feeRequired !== 'boolean') return { error: 'Informe se o pagamento é obrigatório para confirmar a reserva.' };
  const feeRequired = body.feeRequired;
  // Cancelamento automático só faz sentido quando o pagamento é obrigatório.
  const feeAutoCancel = feeRequired && body.feeAutoCancel === true;
  let feeCancelDaysBefore: number | null = null;
  if (feeAutoCancel) {
    feeCancelDaysBefore = Number(body.feeCancelDaysBefore);
    if (!Number.isInteger(feeCancelDaysBefore) || feeCancelDaysBefore < 1 || feeCancelDaysBefore > MAX_CANCEL_DAYS_BEFORE) {
      return { error: `Informe quantos dias antes da reserva cancelar (1 a ${MAX_CANCEL_DAYS_BEFORE}). O boleto vence ${FEE_DUE_DAYS_BEFORE} dias antes e o pagamento feito no vencimento leva até 2 dias para ser confirmado pelo banco.` };
    }
  }
  return { feeCents, feeDescription, feeRequired, feeAutoCancel, feeCancelDaysBefore };
};

export const managerIds = async (condominiumId: string, exceptId?: string | null) => {
  const result = await query<{ id: string }>(
    `select id from users where condominium_id=$1 and role in ('sindico','subsindico') and login_enabled=true and deleted_at is null and ($2::uuid is null or id<>$2::uuid)`,
    [condominiumId, exceptId || null],
  );
  return result.rows.map(row => row.id);
};

// Boleto da reserva pago (webhook ou consulta ao banco): reserva com
// pagamento obrigatório vira "Confirmada". Avisa o morador e a administração
// uma única vez (fee_paid_notified_at). Nunca lança.
export const notifyReservationFeesPaid = async (invoiceIds: string[]) => {
  if (!invoiceIds.length) return 0;
  try {
    const result = await query<{ id: string; condominium_id: string; requested_by: string; fee_required: boolean; status: string; starts_at: Date; space_name: string; requester: string }>(
      `update space_reservations r set fee_paid_notified_at=now(), updated_at=now()
       from invoices i, reservable_spaces s, users u
       where i.id=r.invoice_id and i.id=any($1::uuid[]) and i.status='paid'
         and r.fee_paid_notified_at is null and s.id=r.space_id and u.id=r.requested_by
       returning r.id, r.condominium_id, r.requested_by, r.fee_required, r.status, r.starts_at, s.name as space_name, coalesce(u.full_name,u.username) as requester`,
      [invoiceIds],
    );
    for (const row of result.rows) {
      const day = brDate(reservationLocalDate(new Date(row.starts_at)));
      const active = row.status === 'approved';
      await notifyUsers({
        condominiumId: row.condominium_id, recipientIds: [row.requested_by],
        title: active && row.fee_required ? 'Reserva confirmada' : 'Pagamento da reserva confirmado',
        body: active
          ? `${row.space_name} em ${day}: recebemos o pagamento da taxa${row.fee_required ? ' e sua reserva está confirmada' : ''}.`
          : `${row.space_name} em ${day}: recebemos o pagamento da taxa. Como a reserva está cancelada, fale com a administração sobre o reembolso.`,
        screen: 'SpaceReservations',
      });
      await notifyUsers({
        condominiumId: row.condominium_id, recipientIds: await managerIds(row.condominium_id),
        title: active ? 'Taxa de reserva paga' : 'Taxa paga de reserva cancelada',
        body: active
          ? `${row.requester} pagou a taxa de ${row.space_name} (${day})${row.fee_required ? '. A reserva está confirmada' : ''}.`
          : `${row.requester} pagou a taxa de ${row.space_name} (${day}), mas a reserva está cancelada. O reembolso é feito fora do sistema.`,
        screen: 'SpaceReservations',
      });
    }
    return result.rows.length;
  } catch (error) {
    console.error('notifyReservationFeesPaid failed', { invoiceIds, error });
    return 0;
  }
};

// Cancela o boleto da reserva no Inter e marca 'canceled' aqui. Boleto pago
// não é tocado. Retorna o que aconteceu, para quem chamou decidir o aviso.
export const cancelReservationInvoice = async (
  invoiceId: string,
  reason: string,
  getIntegration: (condominiumId: string) => Promise<InterIntegrationConfig | null>,
): Promise<'canceled' | 'paid' | 'none' | 'failed'> => {
  const result = await query<{ id: string; condominium_id: string; external_id: string | null; status: string; paid_at: string | null }>(
    `select id, condominium_id, external_id, status, paid_at from invoices where id=$1 and deleted_at is null`, [invoiceId],
  );
  const invoice = result.rows[0];
  if (!invoice || invoice.status === 'canceled') return 'none';
  if (invoice.status === 'paid' || invoice.paid_at) return 'paid';
  if (invoice.external_id) {
    try {
      const integration = await getIntegration(invoice.condominium_id);
      if (!integration) throw new Error('Integração Banco Inter não configurada.');
      await cancelInterBoleto(invoice.external_id, reason, integration);
    } catch (error) {
      console.error('cancelReservationInvoice: Inter cancel failed', { invoiceId, error });
      return 'failed';
    }
  }
  await query(`update invoices set status='canceled'::invoice_status, cancellation_reason=coalesce(cancellation_reason,$2) where id=$1 and status<>'paid'::invoice_status`, [invoiceId, reason]);
  return 'canceled';
};

type OpenFeeRow = {
  reservation_id: string; condominium_id: string; requested_by: string; starts_at: Date;
  fee_cents: number; fee_required: boolean; fee_auto_cancel: boolean; fee_cancel_days_before: number | null;
  invoice_id: string; external_id: string | null; provider_situation: string | null; provider_situation_at: string | Date | null;
  due_date: string | Date; space_name: string; requester: string; email: string | null; unit_label: string | null; condominium_name: string | null;
};

const openFeeRows = async (extraWhere: string, params: unknown[]) => query<OpenFeeRow>(
  `select r.id reservation_id, r.condominium_id, r.requested_by, r.starts_at, r.fee_cents, r.fee_required, r.fee_auto_cancel, r.fee_cancel_days_before,
          i.id invoice_id, i.external_id, i.provider_situation, i.provider_situation_at, i.due_date,
          s.name space_name, coalesce(u.full_name,u.username) requester, u.email, b.name || ' / ' || un.number unit_label, c.name condominium_name
   from space_reservations r
   join invoices i on i.id=r.invoice_id
   join reservable_spaces s on s.id=r.space_id
   join users u on u.id=r.requested_by
   join condominiums c on c.id=r.condominium_id
   left join units un on un.id=u.unit_id left join blocks b on b.id=un.block_id
   where r.status='approved' and r.fee_cents is not null and i.deleted_at is null
     and i.status in ('issued'::invoice_status,'overdue'::invoice_status) and i.paid_at is null
     and ${extraWhere}`,
  params,
);

// Só age sobre boleto com consulta recente ao banco confirmando que segue em
// aberto (mesma regra do aviso de vencido): na dúvida, não cobra nem cancela.
const confirmStillOpen = async (rows: OpenFeeRow[], sync: BankSync) => {
  const atBank = rows.filter(row => row.external_id).map(row => ({
    id: row.invoice_id, condominium_id: row.condominium_id, external_id: row.external_id as string,
    provider_situation: row.provider_situation, provider_situation_at: row.provider_situation_at,
  } satisfies BankInvoiceRef));
  if (atBank.length) await sync(atBank).catch(error => console.error('reservation fee bank sync failed', error));
  if (!rows.length) return new Set<string>();
  const fresh = await query<{ id: string }>(
    `select id from invoices where id=any($1::uuid[]) and status in ('issued'::invoice_status,'overdue'::invoice_status) and paid_at is null
       and (external_id is null or provider_situation_at > now() - interval '${BANK_CONFIRMATION_WINDOW}')`,
    [rows.map(row => row.invoice_id)],
  );
  return new Set(fresh.rows.map(row => row.id));
};

const pendingResidentText = (row: OpenFeeRow, day: string) => {
  if (row.fee_required && row.fee_auto_cancel && row.fee_cancel_days_before) {
    return `Sua reserva de ${row.space_name} em ${day} ainda não foi paga. Se o pagamento não for confirmado até ${brDate(feeCancelDate(new Date(row.starts_at), row.fee_cancel_days_before))}, ela será cancelada automaticamente.`;
  }
  if (row.fee_required) return `Sua reserva de ${row.space_name} em ${day} ainda não foi paga e não está confirmada. Pague o boleto o quanto antes; a administração pode cancelar a reserva.`;
  return `A taxa da sua reserva de ${row.space_name} em ${day} ainda não foi paga e ficou registrada como débito com o condomínio.`;
};

// Job diário (9h): lembrete 3 dias antes do vencimento, aviso de pagamento
// pendente depois da folga de compensação e cancelamento automático.
export const runReservationFeeChecks = async (
  sync: BankSync,
  getIntegration: (condominiumId: string) => Promise<InterIntegrationConfig | null>,
  today = todayInSaoPaulo(),
) => {
  const summary = { dueSoon: 0, pending: 0, canceled: 0, cancelFailed: 0 };

  // 1) Vence em 3 dias (o lembrete genérico fala em juros e multa, que a
  // taxa de reserva não tem, por isso ela é excluída dele e avisada aqui).
  const dueSoon = await query<{ id: string; condominium_id: string; user_id: string; amount_cents: number; due_date: string | Date; email: string | null; name: string; condominium_name: string | null; space_name: string; starts_at: Date }>(
    `update invoices i set due_soon_notified_at=now()
     from space_reservations r, reservable_spaces s, users u, condominiums c
     where i.invoice_type='reservation' and r.id=i.space_reservation_id and r.status='approved' and s.id=r.space_id and u.id=i.user_id and c.id=i.condominium_id
       and i.status in ('pending_provider'::invoice_status,'issued'::invoice_status) and i.paid_at is null and i.deleted_at is null
       and i.due_soon_notified_at is null and i.due_date = $1::date
     returning i.id, i.condominium_id, i.user_id, i.amount_cents, i.due_date, u.email, coalesce(u.full_name,u.username) as name, c.name as condominium_name, s.name as space_name, r.starts_at`,
    [addDays(today, 3)],
  );
  for (const row of dueSoon.rows) {
    const day = brDate(reservationLocalDate(new Date(row.starts_at)));
    const due = brDate(isoOf(row.due_date));
    await notifyUsers({ condominiumId: row.condominium_id, recipientIds: [row.user_id], title: 'Taxa de reserva vence em 3 dias', body: `O boleto de ${money(row.amount_cents)} da reserva de ${row.space_name} (${day}) vence em ${due}.`, screen: 'Invoices' });
    if (row.email) await sendReservationFeeDueSoonEmail({ to: row.email, name: row.name, condominiumName: row.condominium_name || '', spaceName: row.space_name, reservationDay: day, amount: money(row.amount_cents), dueDate: due }).catch(error => console.error('reservation due soon email failed', { invoiceId: row.id, error }));
    summary.dueSoon += 1;
  }

  // 2) Pagamento pendente: depois que o vencimento passou e a compensação de
  // um pagamento feito no último dia já teria chegado.
  const maxDue = latestChargeableDueDate(today);
  const pending = await openFeeRows(`r.fee_overdue_notified_at is null and i.due_date <= $1::date`, [maxDue]);
  const pendingOpen = await confirmStillOpen(pending.rows, sync);
  for (const row of pending.rows.filter(item => pendingOpen.has(item.invoice_id))) {
    const marked = await query(`update space_reservations set fee_overdue_notified_at=now() where id=$1 and fee_overdue_notified_at is null returning id`, [row.reservation_id]);
    if (!marked.rows[0]) continue;
    const day = brDate(reservationLocalDate(new Date(row.starts_at)));
    const body = pendingResidentText(row, day);
    await notifyUsers({ condominiumId: row.condominium_id, recipientIds: [row.requested_by], title: 'Taxa de reserva pendente', body, screen: 'SpaceReservations' });
    if (row.email) await sendReservationFeePendingEmail({ to: row.email, name: row.requester, condominiumName: row.condominium_name || '', message: body, amount: money(row.fee_cents), dueDate: brDate(isoOf(row.due_date)) }).catch(error => console.error('reservation pending email failed', { reservationId: row.reservation_id, error }));
    const action = row.fee_required && row.fee_auto_cancel && row.fee_cancel_days_before
      ? `Será cancelada automaticamente em ${brDate(feeCancelDate(new Date(row.starts_at), row.fee_cancel_days_before))} se não for paga.`
      : row.fee_required ? 'Sem cancelamento automático: decida em Reserva de espaços se mantém ou cancela.'
      : 'O valor ficou registrado como débito.';
    await notifyUsers({ condominiumId: row.condominium_id, recipientIds: await managerIds(row.condominium_id), title: 'Taxa de reserva pendente', body: `${row.requester}${row.unit_label ? ` (${row.unit_label})` : ''} não pagou a taxa de ${money(row.fee_cents)} da reserva de ${row.space_name} em ${day}. ${action}`, screen: 'SpaceReservations' });
    summary.pending += 1;
  }

  // 3) Cancelamento automático no dia configurado (ou depois, se a folga de
  // compensação ainda não tinha passado), sempre antes da reserva começar.
  const toCancel = (await openFeeRows(`r.fee_required and r.fee_auto_cancel and r.fee_cancel_days_before is not null and r.starts_at > now() and i.due_date <= $1::date`, [maxDue]))
    .rows.filter(row => feeCancelDate(new Date(row.starts_at), row.fee_cancel_days_before as number) <= today);
  const cancelOpen = await confirmStillOpen(toCancel, sync);
  for (const row of toCancel.filter(item => cancelOpen.has(item.invoice_id))) {
    const reason = 'Reserva cancelada por falta de pagamento';
    const outcome = await cancelReservationInvoice(row.invoice_id, reason, getIntegration);
    if (outcome === 'failed') { summary.cancelFailed += 1; continue; } // tenta de novo amanhã
    if (outcome === 'paid') continue; // pagou no meio do caminho: o aviso de pago cuida
    const canceled = await withTransaction(async client => {
      const updated = await client.query(`update space_reservations set status='canceled', cancellation_reason=$2, updated_at=now() where id=$1 and status='approved' returning id`, [row.reservation_id, reason]);
      return Boolean(updated.rows[0]);
    });
    if (!canceled) continue;
    const day = brDate(reservationLocalDate(new Date(row.starts_at)));
    await notifyUsers({ condominiumId: row.condominium_id, recipientIds: [row.requested_by], title: 'Reserva cancelada', body: `Sua reserva de ${row.space_name} em ${day} foi cancelada automaticamente porque a taxa não foi paga. O boleto também foi cancelado.`, screen: 'SpaceReservations' });
    if (row.email) await sendReservationCanceledForNonPaymentEmail({ to: row.email, name: row.requester, condominiumName: row.condominium_name || '', spaceName: row.space_name, reservationDay: day, amount: money(row.fee_cents) }).catch(error => console.error('reservation canceled email failed', { reservationId: row.reservation_id, error }));
    await notifyUsers({ condominiumId: row.condominium_id, recipientIds: await managerIds(row.condominium_id), title: 'Reserva cancelada por falta de pagamento', body: `A reserva de ${row.space_name} em ${day} de ${row.requester}${row.unit_label ? ` (${row.unit_label})` : ''} foi cancelada automaticamente e o horário está livre.`, screen: 'SpaceReservations' });
    summary.canceled += 1;
  }
  return summary;
};
