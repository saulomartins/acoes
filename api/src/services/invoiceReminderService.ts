import { query, withTransaction } from '../db';
import { latestChargeableDueDate, todayInSaoPaulo } from '../utils/businessDays';
import { notifyUsers } from './notificationService';
import { sendInvoiceDueSoonEmail, sendInvoiceOverdueEmail } from './emailService';

const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// due_date pode chegar como Date (padrão do driver pg para colunas `date`)
// ou como string ISO, dependendo de qual query a originou.
const formatDateBr = (dueDate: unknown) => {
  const iso = dueDate instanceof Date ? dueDate.toISOString() : String(dueDate ?? '');
  return iso.slice(0, 10).split('-').reverse().join('/');
};

// Chamado logo após um boleto ser criado (emissão individual, lote mensal ou
// parcela de acordo) — o morador é avisado assim que a cobrança existe, sem
// depender do job diário. Nunca lança: uma falha aqui não pode desfazer/
// invalidar a emissão que já aconteceu.
export const notifyNewInvoice = async (invoice: { id: string; condominiumId: string; userId: string; amountCents: number; dueDate: unknown }) => {
  try {
    await notifyUsers({
      condominiumId: invoice.condominiumId,
      recipientIds: [invoice.userId],
      title: 'Novo boleto disponível',
      body: `Um boleto de ${money(invoice.amountCents)} foi emitido, com vencimento em ${formatDateBr(invoice.dueDate)}.`,
      screen: 'Invoices',
    });
  } catch (error) {
    console.error('notifyNewInvoice failed', { invoiceId: invoice.id, error });
  }
};

export type BankInvoiceRef = {
  id: string; condominium_id: string; external_id: string;
  provider_situation: string | null; provider_situation_at: string | Date | null;
};
// Consulta os boletos no banco e grava a situação atual (pago, atrasado...).
// Injetada (syncStaleInterInvoices, em invoiceRoutes) para este serviço não
// importar as rotas.
export type BankSync = (invoices: BankInvoiceRef[]) => Promise<unknown>;

// Um boleto do banco só é dado como vencido com uma consulta recente ao banco
// confirmando que não foi pago.
const BANK_CONFIRMATION_WINDOW = '15 minutes';

// Boletos que acabaram de vencer: muda para 'overdue' e avisa o morador
// (push + e-mail), uma única vez por boleto.
//
// ANTES DE AVISAR, CONFERE NO BANCO. O "pago" de um boleto do Inter só chega
// por webhook ou por uma consulta ao banco (abrir a lista, "Atualizar todos").
// Sem webhook funcionando, um boleto pago dias antes continuava 'issued' aqui,
// e o job das 9h mandava "Seu boleto está vencido" para quem já tinha pagado
// (caso real: pago em 07/12, aviso de vencido em 11/12). Agora:
//   - o banco diz pago        -> vira 'paid' na consulta, nenhum aviso;
//   - o banco diz em aberto   -> vira 'overdue' e o morador é avisado;
//   - o banco não respondeu   -> fica como está, sem aviso; a próxima rodada
//                                (abertura da lista ou job do dia seguinte)
//                                tenta de novo. Na dúvida, não cobra.
// Boleto sem external_id (lançado fora do banco) não tem o que conferir.
//
// FOLGA DE COMPENSAÇÃO: boleto pago no próprio dia do vencimento só aparece
// como pago no dia útil seguinte. O aviso só sai depois que esse dia útil
// terminou (latestChargeableDueDate): vence qui -> aviso a partir de sáb;
// vence sex -> aviso a partir de ter. Até lá o boleto segue "em aberto".
//
// Dedupe: evento 'overdue_notice' em invoice_events, sob um advisory lock.
// Não dá mais para usar a transição issued -> overdue como marcador, porque o
// banco (webhook ou consulta) pode gravar 'overdue' (ATRASADO no Inter) antes
// do aviso sair — por isso boletos já 'overdue' sem aviso também entram.
// Na primeira execução desta versão, os boletos que JÁ estavam vencidos são
// marcados como avisados (o código antigo avisava na própria transição), para
// ninguém receber o mesmo aviso de novo.
//
// 'pending_provider' nunca entra: é um boleto que o banco ainda não confirmou
// (EM_PROCESSAMENTO no Inter, ou qualquer situação não mapeada): não existe
// linha digitável nem Pix, então o morador não teria como pagar mesmo
// querendo. Marcá-lo como vencido mostrava "Atrasado" na Gestão de cobranças
// e ainda disparava push de cobrança para quem não recebeu boleto nenhum.
// Esses ficam no card "Aguardando o banco", que é o lugar deles.
const NOTICE_LOCK = `select pg_advisory_xact_lock(hashtext('invoice-overdue-notice'))`;

const markLegacyOverdueOnFirstRun = () => withTransaction(async client => {
  await client.query(NOTICE_LOCK);
  const any = await client.query(`select 1 from invoice_events where event_type = 'overdue_notice' limit 1`);
  if (any.rows.length) return;
  const marked = await client.query(
    `insert into invoice_events (invoice_id, event_type, details)
     select id, 'overdue_notice', '{"legacy": true}'::jsonb from invoices
     where status = 'overdue'::invoice_status and deleted_at is null`,
  );
  console.log(`Aviso de vencido: ${marked.rowCount} boleto(s) já vencido(s) marcados como avisados (primeira execução).`);
});

export const transitionOverdueInvoices = async (syncWithBank: BankSync, condominiumId?: string | null, today = todayInSaoPaulo()): Promise<number> => {
  await markLegacyOverdueOnFirstRun();
  const maxDue = latestChargeableDueDate(today);
  const candidates = await query<{ id: string; condominium_id: string; external_id: string | null; provider_situation: string | null; provider_situation_at: string | Date | null }>(
    `select i.id, i.condominium_id, i.external_id, i.provider_situation, i.provider_situation_at
     from invoices i
     where i.deleted_at is null and i.due_date <= $2::date
       and (i.status = 'issued'::invoice_status
            or (i.status = 'overdue'::invoice_status and i.due_date > $2::date - 60))
       and ($1::uuid is null or i.condominium_id = $1::uuid)
       and not exists (select 1 from invoice_events e where e.invoice_id = i.id and e.event_type = 'overdue_notice')`,
    [condominiumId || null, maxDue],
  );
  if (!candidates.rows.length) return 0;

  const atBank = candidates.rows.filter((row): row is BankInvoiceRef => !!row.external_id);
  if (atBank.length) {
    await syncWithBank(atBank).catch(error => console.error('transitionOverdueInvoices bank sync failed', error));
  }

  const rows = await withTransaction(async client => {
    await client.query(NOTICE_LOCK);
    const result = await client.query<{
      id: string; condominium_id: string; user_id: string; amount_cents: number; due_date: string; invoice_type: string;
      email: string | null; full_name: string | null; username: string; condominium_name: string | null;
    }>(
      `update invoices i set status='overdue'::invoice_status
       from users u, condominiums c
       where i.id = any($1::uuid[])
         and i.status in ('issued'::invoice_status, 'overdue'::invoice_status)
         and i.due_date <= $2::date and i.deleted_at is null
         and (i.external_id is null or i.provider_situation_at > now() - interval '${BANK_CONFIRMATION_WINDOW}')
         and not exists (select 1 from invoice_events e where e.invoice_id = i.id and e.event_type = 'overdue_notice')
         and u.id = i.user_id and c.id = i.condominium_id
       returning i.id, i.condominium_id, i.user_id, i.amount_cents, i.due_date, i.invoice_type,
         u.email, u.full_name, u.username, c.name as condominium_name`,
      [candidates.rows.map(row => row.id), maxDue],
    );
    if (result.rows.length) {
      await client.query(
        `insert into invoice_events (invoice_id, event_type) select unnest($1::uuid[]), 'overdue_notice'`,
        [result.rows.map(row => row.id)],
      );
    }
    return result.rows;
  });

  for (const invoice of rows) {
    // Taxa de reserva: vira 'overdue' aqui, mas o aviso (sem juros/multa, com o
    // que acontece com a reserva) sai do reservationFeeService.
    if (invoice.invoice_type === 'reservation') continue;
    try {
      await notifyUsers({
        condominiumId: invoice.condominium_id,
        recipientIds: [invoice.user_id],
        title: 'Boleto vencido',
        body: `Seu boleto de ${money(invoice.amount_cents)}, com vencimento em ${formatDateBr(invoice.due_date)}, está em atraso. Regularize o quanto antes.`,
        screen: 'Invoices',
      });
    } catch (error) {
      console.error('transitionOverdueInvoices notify failed', { invoiceId: invoice.id, error });
    }
    if (invoice.email) {
      try {
        await sendInvoiceOverdueEmail(invoice.email, invoice.full_name || invoice.username, invoice.condominium_name || '', money(invoice.amount_cents), formatDateBr(invoice.due_date));
      } catch (error) {
        console.error('transitionOverdueInvoices email failed', { invoiceId: invoice.id, error });
      }
    }
  }
  return rows.length;
};

// Boletos que vencem daqui a exatamente 3 dias — roda só pelo job diário
// (não faz sentido num lazy-recompute por GET, já que precisa avisar mesmo
// que ninguém abra o app naquele dia). due_soon_notified_at é o dedupe.
export const notifyDueSoonInvoices = async (): Promise<number> => {
  const result = await query<{
    id: string; condominium_id: string; user_id: string; amount_cents: number; due_date: string;
    email: string | null; full_name: string | null; username: string; condominium_name: string | null;
  }>(
    `update invoices i set due_soon_notified_at=now()
     from users u, condominiums c
     where i.status in ('pending_provider'::invoice_status,'issued'::invoice_status)
       and i.due_date = current_date + interval '3 days'
       and i.due_soon_notified_at is null and i.deleted_at is null
       and i.invoice_type <> 'reservation'
       and u.id = i.user_id and c.id = i.condominium_id
     returning i.id, i.condominium_id, i.user_id, i.amount_cents, i.due_date,
       u.email, u.full_name, u.username, c.name as condominium_name`,
  );
  for (const invoice of result.rows) {
    try {
      await notifyUsers({
        condominiumId: invoice.condominium_id,
        recipientIds: [invoice.user_id],
        title: 'Boleto vence em 3 dias',
        body: `Seu boleto de ${money(invoice.amount_cents)} vence em ${formatDateBr(invoice.due_date)}. Evite juros e multa pagando até a data.`,
        screen: 'Invoices',
      });
    } catch (error) {
      console.error('notifyDueSoonInvoices notify failed', { invoiceId: invoice.id, error });
    }
    if (invoice.email) {
      try {
        await sendInvoiceDueSoonEmail(invoice.email, invoice.full_name || invoice.username, invoice.condominium_name || '', money(invoice.amount_cents), formatDateBr(invoice.due_date));
      } catch (error) {
        console.error('notifyDueSoonInvoices email failed', { invoiceId: invoice.id, error });
      }
    }
  }
  return result.rows.length;
};
