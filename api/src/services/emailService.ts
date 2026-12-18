import { config } from '../config';
import nodemailer from 'nodemailer';

export type EmailAttachment = { filename: string; content: Buffer; contentType: string };
type EmailInput = { to: string; subject: string; html: string; attachments?: EmailAttachment[] };

export const sendEmail = async ({ to, subject, html, attachments }: EmailInput) => {
  const smtp = config.email.smtp;
  if (smtp.host && smtp.user && smtp.pass && config.email.from) {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
    });
    const info = await transporter.sendMail({
      from: config.email.from,
      to,
      subject,
      html,
      ...(config.email.replyTo ? { replyTo: config.email.replyTo } : {}),
      ...(attachments?.length ? { attachments: attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType })) } : {}),
    });
    return { status: 'sent' as const, data: { messageId: info.messageId, provider: 'smtp' } };
  }

  if (!config.email.resendApiKey || !config.email.from) {
    if (process.env.NODE_ENV === 'production') throw new Error('Email service is not configured (SMTP or Resend)');
    console.warn(`Email not sent (SMTP/Resend not configured): ${subject} -> ${to}`);
    return { status: 'pending_configuration' as const };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.email.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.email.from,
      to: [to],
      subject,
      html,
      ...(config.email.replyTo ? { reply_to: config.email.replyTo } : {}),
      // Resend recebe o arquivo em base64 no próprio corpo.
      ...(attachments?.length ? { attachments: attachments.map(a => ({ filename: a.filename, content: a.content.toString('base64'), content_type: a.contentType })) } : {}),
    }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Resend returned ${response.status}: ${JSON.stringify(data)}`);
  return { status: 'sent' as const, data };
};

const resetLink = (resetToken: string, extra = '') => {
  const baseUrl = config.webUrl.trim();
  const path = `redefinir-senha?token=${encodeURIComponent(resetToken)}${extra}`;
  return baseUrl.endsWith('://') ? `${baseUrl}${path}` : `${baseUrl.replace(/\/$/, '')}/${path}`;
};

const ROLE_LABEL: Record<string, string> = { admin_geral: 'Administrador geral', sindico: 'Síndico', subsindico: 'Subsíndico', proprietario: 'Proprietário', inquilino: 'Inquilino' };
const buttonStyle = 'display:inline-block;background:#255eab;color:white;text-decoration:none;padding:13px 20px;border-radius:8px;font-weight:bold';

// "Esqueci minha senha". Um e-mail pode ter mais de uma conta: aí vai um
// link por conta, cada um identificado pelo perfil e usuário de acesso.
export const sendPasswordResetEmail = (to: string, name: string, accounts: Array<{ token: string; username: string; role: string }>) => {
  const several = accounts.length > 1;
  const links = several
    ? `<p>Este e-mail está ligado a ${accounts.length} contas. Escolha qual senha você quer redefinir — cada botão altera só aquela conta:</p>
       ${accounts.map(account => `<div style="border:1px solid #e4e9ee;border-radius:8px;padding:12px 14px;margin:10px 0">
         <div style="margin-bottom:8px"><strong>${escapeHtml(ROLE_LABEL[account.role] || account.role)}</strong> — usuário <strong>${escapeHtml(account.username)}</strong></div>
         <a href="${resetLink(account.token)}" style="${buttonStyle}">Criar nova senha desta conta</a></div>`).join('')}`
    : `<p><a href="${resetLink(accounts[0].token)}" style="${buttonStyle}">Criar nova senha</a></p>`;
  return sendEmail({
    to,
    subject: 'Redefinição de senha — Lar em Dia',
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
      <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
        <h2 style="margin-top:0">Redefinição de senha</h2>
        <p>Olá, ${escapeHtml(name)}.</p>
        <p>Recebemos uma solicitação para redefinir sua senha no Lar em Dia.</p>
        ${links}
        <p>${several ? 'Os links expiram' : 'Este link expira'} em 30 minutos e só ${several ? 'podem' : 'pode'} ser utilizado${several ? 's' : ''} uma vez.</p>
        <p style="color:#6f7e8d;font-size:13px">Se você não fez esta solicitação, ignore este e-mail. Sua senha continuará a mesma.</p>
      </div></body></html>`,
  });
};

// Cadastro novo e reset pela administração (credentialService): nunca leva
// senha por escrito — só um link de uso único para a pessoa criar a dela.
export const sendAccessLinkEmail = (input: { to: string; name: string; username: string; condominiumName: string; token: string; kind: 'welcome' | 'reset'; expiresAt: Date }) => {
  const welcome = input.kind === 'welcome';
  const link = resetLink(input.token, welcome ? '&primeiro-acesso=1' : '');
  const expires = input.expiresAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return sendEmail({
    to: input.to,
    subject: welcome ? `Crie sua senha — ${input.condominiumName || 'Lar em Dia'}` : 'Crie uma nova senha — Lar em Dia',
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">${welcome ? 'Bem-vindo(a) ao Lar em Dia' : 'Crie uma nova senha'}</h2>
      <p>Olá, ${escapeHtml(input.name)}.</p>
      <p>${welcome
        ? `Seu cadastro foi realizado no condomínio <strong>${escapeHtml(input.condominiumName || '')}</strong>. Para entrar, crie a sua senha pelo botão abaixo.`
        : `A administração do condomínio <strong>${escapeHtml(input.condominiumName || '')}</strong> pediu um novo acesso para você. A senha anterior não vale mais — crie uma nova pelo botão abaixo.`}</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">Seu usuário de acesso: <strong>${escapeHtml(input.username)}</strong><br/><span style="color:#6f7e8d;font-size:13px">Você também pode entrar com o seu CPF ou e-mail.</span></p>
      <p><a href="${link}" style="display:inline-block;background:#255eab;color:white;text-decoration:none;padding:13px 20px;border-radius:8px;font-weight:bold">Criar minha senha</a></p>
      <p>O link vale até <strong>${escapeHtml(expires)}</strong> e só pode ser usado uma vez. Depois disso, peça um novo acesso à administração do condomínio.</p>
      <p style="color:#6f7e8d;font-size:13px">Ninguém do condomínio ou do Lar em Dia vai pedir a sua senha. Se você não esperava este e-mail, procure a administração.</p>
    </div></body></html>`,
  });
};

export const sendPasswordChangedEmail = (to: string, name: string) => sendEmail({
  to,
  subject: 'Sua senha foi alterada — Lar em Dia',
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Sua senha foi alterada</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      <p>A senha da sua conta no Lar em Dia acabou de ser criada ou alterada.</p>
      <p>Se foi você, não precisa fazer nada.</p>
      <p><strong>Se não foi você</strong>, use "Esqueci minha senha" na tela de entrada para criar outra agora mesmo e avise a administração do condomínio.</p>
    </div></body></html>`,
});

const formatMonthLabel = (referenceMonth: Date) =>
  referenceMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatCurrencyBRL = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Detalhe do plano vinculado ao condomínio no momento da fatura — usado só
// pra montar a explicação de "por que esse valor" no e-mail abaixo. Um tipo
// por vez (union), igual ao plan_type de platform_plans.
export type PlatformInvoicePlanDetail =
  | { type: 'per_active_user'; priceCentsPerUser: number; minimumPriceCents: number }
  | { type: 'tiered_bracket'; tierMin: number; tierMax: number | null }
  | { type: 'included_overage'; includedQuantity: number; basePriceCents: number; overagePriceCents: number; overageUnits: number; overageAmountCents: number };

// Linhas de detalhamento do valor cobrado, específicas de cada tipo de
// plano — é aqui que o e-mail explica por que o total pode ser diferente
// do preço "de tabela" do plano (excedente sobre a quantidade incluída,
// valor mínimo mensal aplicado etc.), em vez de só mostrar um número seco.
const planDetailRows = (detail: PlatformInvoicePlanDetail, activeUsers: number): string => {
  if (detail.type === 'included_overage') {
    const overageRow = detail.overageUnits > 0
      ? `<br/>Usuários excedentes: <strong>${detail.overageUnits}</strong> × ${escapeHtml(formatCurrencyBRL(detail.overagePriceCents))} = <strong>${escapeHtml(formatCurrencyBRL(detail.overageAmountCents))}</strong>`
      : `<br/><span style="color:#0f927f">Dentro dos ${detail.includedQuantity} usuário${detail.includedQuantity === 1 ? '' : 's'} incluído${detail.includedQuantity === 1 ? '' : 's'} — sem cobrança de excedente este mês.</span>`;
    return `Valor base do plano: <strong>${escapeHtml(formatCurrencyBRL(detail.basePriceCents))}</strong>
      (até ${detail.includedQuantity} usuário${detail.includedQuantity === 1 ? '' : 's'} incluído${detail.includedQuantity === 1 ? '' : 's'})${overageRow}`;
  }
  if (detail.type === 'per_active_user') {
    const linearTotal = detail.priceCentsPerUser * activeUsers;
    const floorApplied = linearTotal < detail.minimumPriceCents;
    const floorRow = floorApplied
      ? `<br/><span style="color:#d89a2b">Valor mínimo mensal aplicado — o cálculo por usuário ficaria em ${escapeHtml(formatCurrencyBRL(linearTotal))}, abaixo do mínimo de ${escapeHtml(formatCurrencyBRL(detail.minimumPriceCents))}.</span>`
      : '';
    return `Preço por usuário ativo: <strong>${escapeHtml(formatCurrencyBRL(detail.priceCentsPerUser))}</strong>${floorRow}`;
  }
  const rangeLabel = detail.tierMax === null ? `a partir de ${detail.tierMin}` : `${detail.tierMin} a ${detail.tierMax}`;
  return `Faixa contratada: <strong>${rangeLabel} usuários ativos</strong> — valor fixo desta faixa.`;
};

// Cobrança Pix já criada no Mercado Pago pra essa fatura (ver
// mercadoPagoService.ts) — ausente quando MERCADOPAGO_ACCESS_TOKEN não
// está configurado, ou quando a criação da cobrança falhou; nesses casos o
// e-mail sai só informativo, sem bloco de pagamento (nunca falha o envio
// do aviso da fatura por causa disso).
export type PlatformInvoicePix = { copyPaste: string; expiresAt: string | null };

const pixBlockHtml = (pix?: PlatformInvoicePix | null) => {
  if (!pix?.copyPaste) return '';
  const expiryLine = pix.expiresAt
    ? `<p style="color:#6f7e8d;font-size:13px;margin-top:-6px">Válido até ${escapeHtml(new Date(pix.expiresAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}.</p>`
    : '';
  return `
      <p style="font-weight:bold;margin-bottom:6px">Pagar agora com Pix</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px;font-family:monospace;font-size:12px;word-break:break-all">${escapeHtml(pix.copyPaste)}</p>
      ${expiryLine}
      <p style="color:#6f7e8d;font-size:13px">Copie o código acima e cole na opção "Pix Copia e Cola" do seu banco.</p>`;
};

export const sendPlatformInvoiceEmail = (
  to: string,
  name: string,
  condominiumName: string,
  planName: string,
  planDetail: PlatformInvoicePlanDetail,
  referenceMonth: Date,
  amountCents: number,
  activeUsers: number,
  pix?: PlatformInvoicePix | null,
  dueDate?: Date | null,
  // Renovação automática do Pix expirado (renewExpiredPlatformInvoicePix):
  // mesma fatura, só troca o assunto e explica por que chegou um código novo.
  pixRenewed = false,
) => sendEmail({
  to,
  subject: pixRenewed ? `Novo código Pix — Fatura da plataforma de ${formatMonthLabel(referenceMonth)}` : `Fatura da plataforma — ${formatMonthLabel(referenceMonth)}`,
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">${pixRenewed ? 'Novo código Pix da sua fatura' : 'Fatura da plataforma'}</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      ${pixRenewed
        ? `<p>O código Pix da fatura de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong> do condomínio
      <strong>${escapeHtml(condominiumName || '')}</strong> expirou sem pagamento, então geramos um novo abaixo. O valor é o mesmo;
      <strong>o código anterior não vale mais</strong>.</p>`
        : `<p>A fatura de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong> do condomínio
      <strong>${escapeHtml(condominiumName || '')}</strong> já está disponível.</p>`}
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Plano contratado: <strong>${escapeHtml(planName)}</strong><br/>
        ${planDetailRows(planDetail, activeUsers)}<br/>
        Usuários ativos cobrados: <strong>${activeUsers}</strong>
      </p>
      <p style="background:#eaf1fb;border-radius:8px;padding:14px 16px;font-size:16px">
        Valor total do mês: <strong>${escapeHtml(formatCurrencyBRL(amountCents))}</strong>
        ${dueDate ? `<br/><span style="font-size:14px">Vencimento: <strong>${escapeHtml(dueDate.toLocaleDateString('pt-BR', { timeZone: 'UTC' }))}</strong></span>` : ''}
      </p>
      ${pixBlockHtml(pix)}
      <p style="color:#6f7e8d;font-size:13px">Este valor se refere à assinatura da plataforma pelo condomínio, não a taxas condominiais dos moradores.</p>
    </div></body></html>`,
});

// Lembretes da fatura da plataforma (job diário): "vence em 3 dias" e "em
// atraso", cada um no máximo uma vez por fatura. Reenvia o Pix se existir.
export const sendPlatformInvoiceReminderEmail = (
  to: string,
  name: string,
  condominiumName: string,
  referenceMonth: Date,
  amountCents: number,
  dueDate: Date,
  kind: 'due_soon' | 'overdue',
  pix?: PlatformInvoicePix | null,
) => {
  const dueLabel = dueDate.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  const overdue = kind === 'overdue';
  return sendEmail({
    to,
    subject: overdue ? `Fatura da plataforma em atraso — ${formatMonthLabel(referenceMonth)}` : `Fatura da plataforma vence em 3 dias — ${formatMonthLabel(referenceMonth)}`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
      <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
        <h2 style="margin-top:0">${overdue ? 'Fatura da plataforma em atraso' : 'Sua fatura vence em 3 dias'}</h2>
        <p>Olá, ${escapeHtml(name)}.</p>
        <p>A fatura de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong> do condomínio <strong>${escapeHtml(condominiumName || '')}</strong>
        ${overdue ? `venceu em <strong>${escapeHtml(dueLabel)}</strong> e ainda não foi paga.` : `vence em <strong>${escapeHtml(dueLabel)}</strong>.`}</p>
        <p style="background:${overdue ? '#fbeaea' : '#eaf1fb'};border-radius:8px;padding:14px 16px;font-size:16px">
          Valor: <strong>${escapeHtml(formatCurrencyBRL(amountCents))}</strong>
        </p>
        ${pixBlockHtml(pix)}
        <p style="color:#6f7e8d;font-size:13px">Se você já pagou, desconsidere este aviso — a confirmação pode levar alguns instantes.</p>
      </div></body></html>`,
  });
};

// Política de inadimplência (platformSuspensionService.ts): aviso de que a
// gestão fica somente leitura em tal data, ou de que já ficou.
export const sendPlatformSuspensionEmail = (
  to: string,
  name: string,
  condominiumName: string,
  referenceMonth: Date,
  amountCents: number,
  suspendsOn: Date,
  kind: 'warning' | 'restricted',
) => {
  const dateLabel = suspendsOn.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  const restricted = kind === 'restricted';
  return sendEmail({
    to,
    subject: restricted
      ? `Gestão do condomínio em modo somente leitura — fatura de ${formatMonthLabel(referenceMonth)}`
      : `Fatura em atraso: a gestão fica somente leitura em ${dateLabel}`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
      <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
        <h2 style="margin-top:0">${restricted ? 'Gestão em modo somente leitura' : 'Fatura da plataforma em atraso'}</h2>
        <p>Olá, ${escapeHtml(name)}.</p>
        <p>A fatura de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong> do condomínio <strong>${escapeHtml(condominiumName || '')}</strong>
        (${escapeHtml(formatCurrencyBRL(amountCents))}) continua em aberto.</p>
        <p style="background:#fbeaea;border-radius:8px;padding:14px 16px">
          ${restricted
            ? `Desde <strong>${escapeHtml(dateLabel)}</strong>, a gestão do condomínio está em <strong>modo somente leitura</strong> (síndico e subsíndico continuam vendo as informações, mas não conseguem fazer alterações) e <strong>os moradores estão sem acesso ao aplicativo</strong>, vendo apenas um aviso de acesso indisponível que os orienta a procurar a administração do condomínio.`
            : `Se não for paga, a partir de <strong>${escapeHtml(dateLabel)}</strong> a gestão do condomínio fica em <strong>modo somente leitura</strong> e <strong>os moradores ficam sem acesso ao aplicativo</strong>, vendo apenas um aviso de acesso indisponível que os orienta a procurar a administração do condomínio.`}
          Nenhum dado é perdido.
        </p>
        <p>Pague pelo Pix na tela <strong>Início</strong> ou em <strong>Minhas faturas</strong>. ${restricted ? 'O acesso completo volta automaticamente assim que o pagamento é confirmado.' : ''}</p>
        <p style="color:#6f7e8d;font-size:13px">Se já pagou, desconsidere — a confirmação pode levar alguns instantes. Dúvidas ou negociação: responda este e-mail.</p>
      </div></body></html>`,
  });
};

// Aviso de fatura da plataforma cancelada pelo admin geral (fatura indevida
// ou substituída por uma corrigida) — o Pix antigo deixa de valer.
export const sendPlatformInvoiceCanceledEmail = (
  to: string,
  name: string,
  condominiumName: string,
  referenceMonth: Date,
  amountCents: number,
  reason: string,
  replaced: boolean,
) => sendEmail({
  to,
  subject: `Fatura da plataforma cancelada — ${formatMonthLabel(referenceMonth)}`,
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Fatura da plataforma cancelada</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      <p>A fatura de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong> (${escapeHtml(formatCurrencyBRL(amountCents))}) do condomínio
      <strong>${escapeHtml(condominiumName || '')}</strong> foi cancelada pela administração da plataforma.</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">Motivo: ${escapeHtml(reason)}</p>
      <p><strong>Desconsidere o Pix desta fatura</strong> — o código antigo não vale mais.${replaced ? ' Uma nova fatura, com novo Pix, foi enviada em seguida por e-mail.' : ''}</p>
      <p style="color:#6f7e8d;font-size:13px">Se você já pagou esta fatura, responda este e-mail para a administração providenciar o reembolso.</p>
    </div></body></html>`,
});

// Enviado pelo webhook do Mercado Pago (mercadoPagoWebhookRoutes.ts) quando
// o Pix da fatura é confirmado. Como a conta que recebe é pessoa física
// (sem CNPJ, sem nota fiscal automática — ver config.platformReceipt), este
// e-mail funciona como o recibo de verdade: o síndico anexa isso na
// prestação de contas do condomínio. Se PLATFORM_RECEIPT_OWNER_* não
// estiver preenchido no .env, o e-mail sai sem essa identificação — melhor
// avisar que o pagamento foi recebido, mesmo incompleto, do que não avisar.
export const sendPlatformInvoiceReceiptEmail = (
  to: string,
  name: string,
  condominiumName: string,
  referenceMonth: Date,
  amountCents: number,
  // Recibo em PDF (platformReceiptDocument.ts) — o mesmo de "Minhas faturas".
  // Sem ele (falha ao gerar), o e-mail sai sozinho e continua valendo como recibo.
  receiptPdf?: EmailAttachment | null,
) => {
  const owner = config.platformReceipt;
  const today = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const identification = owner.ownerName
    ? `<p>Eu, <strong>${escapeHtml(owner.ownerName)}</strong>${owner.ownerCpf ? `, CPF ${escapeHtml(owner.ownerCpf)}` : ''},
       declaro ter recebido de <strong>${escapeHtml(condominiumName || '')}</strong> a quantia de
       <strong>${escapeHtml(formatCurrencyBRL(amountCents))}</strong> referente à assinatura da plataforma Lar em Dia,
       competência de <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong>.</p>
       <p>${escapeHtml(owner.ownerCity || '')}${owner.ownerCity ? ', ' : ''}${escapeHtml(today)}.</p>`
    : `<p>Recebemos o pagamento de <strong>${escapeHtml(formatCurrencyBRL(amountCents))}</strong> referente à assinatura
       da plataforma Lar em Dia de <strong>${escapeHtml(condominiumName || '')}</strong>, competência de
       <strong>${escapeHtml(formatMonthLabel(referenceMonth))}</strong>.</p>`;
  return sendEmail({
    to,
    subject: `Recibo — Fatura da plataforma paga (${formatMonthLabel(referenceMonth)})`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
      <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
        <h2 style="margin-top:0">Recibo de pagamento</h2>
        <p>Olá, ${escapeHtml(name)}.</p>
        <p>Seu pagamento via Pix foi confirmado. ${receiptPdf
          ? '<strong>O recibo em PDF segue em anexo</strong> — é o comprovante para a prestação de contas do condomínio. Você também pode baixá-lo quando quiser em <strong>Minhas faturas</strong>.'
          : 'Este e-mail serve como recibo — guarde-o para a prestação de contas do condomínio.'}</p>
        <div style="background:#f5f7fb;border-radius:8px;padding:16px 18px">${identification}</div>
        <p style="color:#6f7e8d;font-size:13px">Este valor se refere à assinatura da plataforma pelo condomínio, não a taxas condominiais dos moradores.</p>
      </div></body></html>`,
    attachments: receiptPdf ? [receiptPdf] : undefined,
  });
};

const loginUrl = () => {
  const baseUrl = config.webUrl.trim();
  return baseUrl.endsWith('://') ? `${baseUrl}login` : `${baseUrl.replace(/\/$/, '')}/login`;
};

// Os dois e-mails abaixo são disparados pelo job diário de lembrete de
// boleto (billingReminderScheduler.ts / invoiceReminderService.ts), cada um
// no máximo uma vez por boleto: "vence em 3 dias" é marcado por
// due_soon_notified_at, "vencido" pela própria transição de status
// issued/pending_provider -> overdue, que só acontece uma vez.
export const sendInvoiceDueSoonEmail = (to: string, name: string, condominiumName: string, amountLabel: string, dueDateLabel: string) => sendEmail({
  to,
  subject: `Boleto vence em 3 dias — ${condominiumName || 'Lar em Dia'}`,
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Seu boleto vence em 3 dias</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      <p>O boleto do condomínio <strong>${escapeHtml(condominiumName || '')}</strong> vence em breve:</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Valor: <strong>${escapeHtml(amountLabel)}</strong><br/>
        Vencimento: <strong>${escapeHtml(dueDateLabel)}</strong>
      </p>
      <p><a href="${loginUrl()}" style="display:inline-block;background:#255eab;color:white;text-decoration:none;padding:13px 20px;border-radius:8px;font-weight:bold">Ver meu boleto</a></p>
      <p style="color:#6f7e8d;font-size:13px">Pague até a data de vencimento para evitar juros e multa.</p>
    </div></body></html>`,
});

export const sendInvoiceOverdueEmail = (to: string, name: string, condominiumName: string, amountLabel: string, dueDateLabel: string) => sendEmail({
  to,
  subject: `Boleto vencido — ${condominiumName || 'Lar em Dia'}`,
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Seu boleto está vencido</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      <p>O boleto do condomínio <strong>${escapeHtml(condominiumName || '')}</strong> está em atraso:</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Valor original: <strong>${escapeHtml(amountLabel)}</strong><br/>
        Venceu em: <strong>${escapeHtml(dueDateLabel)}</strong>
      </p>
      <p><a href="${loginUrl()}" style="display:inline-block;background:#255eab;color:white;text-decoration:none;padding:13px 20px;border-radius:8px;font-weight:bold">Regularizar agora</a></p>
      <p style="color:#6f7e8d;font-size:13px">Podem incidir juros e multa conforme o regulamento do condomínio.</p>
    </div></body></html>`,
});

// Taxa de reserva de espaço (reservationFeeService.ts, job diário). Boleto
// sem multa nem juros: por isso não reaproveita os e-mails genéricos acima.
const reservationEmailFrame = (title: string, name: string, body: string, button: string, footnote: string) => `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">${title}</h2>
      <p>Olá, ${escapeHtml(name)}.</p>
      ${body}
      <p><a href="${loginUrl()}" style="display:inline-block;background:#255eab;color:white;text-decoration:none;padding:13px 20px;border-radius:8px;font-weight:bold">${button}</a></p>
      <p style="color:#6f7e8d;font-size:13px">${footnote}</p>
    </div></body></html>`;

// Portaria: encomenda chegou para a unidade (portariaRoutes.ts).
export const sendPackageArrivedEmail = (input: { to: string; name: string; condominiumName: string; unitLabel: string; description: string; carrier: string | null; recipientName: string | null; receivedAt: string }) => sendEmail({
  to: input.to,
  subject: `Chegou uma encomenda para você — ${input.condominiumName || 'Lar em Dia'}`,
  html: reservationEmailFrame('Chegou uma encomenda na portaria', input.name,
    `<p>A portaria do condomínio <strong>${escapeHtml(input.condominiumName)}</strong> recebeu uma encomenda para a sua unidade:</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Unidade: <strong>${escapeHtml(input.unitLabel)}</strong><br/>
        Encomenda: <strong>${escapeHtml(input.description)}</strong><br/>
        ${input.carrier ? `Remetente/transportadora: <strong>${escapeHtml(input.carrier)}</strong><br/>` : ''}
        ${input.recipientName ? `Destinatário na etiqueta: <strong>${escapeHtml(input.recipientName)}</strong><br/>` : ''}
        Recebida em: <strong>${escapeHtml(input.receivedAt)}</strong>
      </p>
      <p>Retire na portaria. Quem retirar terá o nome registrado.</p>`,
    'Abrir o Lar em Dia', 'Este aviso é automático, enviado quando a portaria registra a encomenda.'),
});

export const sendReservationFeeIssuedEmail =(input: { to: string; name: string; spaceName: string; reservationDay: string; amount: string; description: string; dueDate: string; required: boolean }) => sendEmail({
  to: input.to,
  subject: input.required ? `Reserva aprovada: pague a taxa para confirmar — ${input.spaceName}` : `Reserva confirmada — ${input.spaceName}`,
  html: reservationEmailFrame(input.required ? 'Sua reserva foi aprovada' : 'Sua reserva está confirmada', input.name,
    `<p>${input.required
      ? 'A administração aprovou sua reserva. <strong>Ela só fica confirmada depois do pagamento da taxa</strong> até o vencimento abaixo.'
      : 'A administração aprovou sua reserva. O boleto da taxa já está disponível.'}</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Espaço: <strong>${escapeHtml(input.spaceName)}</strong><br/>
        Data da reserva: <strong>${escapeHtml(input.reservationDay)}</strong><br/>
        Taxa: <strong>${escapeHtml(input.amount)}</strong> (${escapeHtml(input.description)})<br/>
        Vencimento: <strong>${escapeHtml(input.dueDate)}</strong>
      </p>`,
    'Ver meu boleto', 'O boleto (com Pix) está em Meus boletos, no aplicativo ou no site. Sem multa nem juros.'),
});

export const sendReservationFeeDueSoonEmail =(input: { to: string; name: string; condominiumName: string; spaceName: string; reservationDay: string; amount: string; dueDate: string }) => sendEmail({
  to: input.to,
  subject: `Taxa de reserva vence em 3 dias — ${input.condominiumName || 'Lar em Dia'}`,
  html: reservationEmailFrame('A taxa da sua reserva vence em 3 dias', input.name,
    `<p>O boleto da taxa de reserva do condomínio <strong>${escapeHtml(input.condominiumName)}</strong> vence em breve:</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Espaço: <strong>${escapeHtml(input.spaceName)}</strong><br/>
        Data da reserva: <strong>${escapeHtml(input.reservationDay)}</strong><br/>
        Valor: <strong>${escapeHtml(input.amount)}</strong><br/>
        Vencimento: <strong>${escapeHtml(input.dueDate)}</strong>
      </p>`,
    'Ver meu boleto', 'O boleto está em Meus boletos, no aplicativo ou no site.'),
});

export const sendReservationFeePendingEmail = (input: { to: string; name: string; condominiumName: string; message: string; amount: string; dueDate: string }) => sendEmail({
  to: input.to,
  subject: `Taxa de reserva pendente — ${input.condominiumName || 'Lar em Dia'}`,
  html: reservationEmailFrame('Taxa de reserva pendente', input.name,
    `<p>${escapeHtml(input.message)}</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Valor: <strong>${escapeHtml(input.amount)}</strong><br/>
        Venceu em: <strong>${escapeHtml(input.dueDate)}</strong>
      </p>`,
    'Ver meu boleto', 'Se você já pagou, desconsidere: a confirmação do banco pode levar até 2 dias úteis.'),
});

export const sendReservationCanceledForNonPaymentEmail = (input: { to: string; name: string; condominiumName: string; spaceName: string; reservationDay: string; amount: string }) => sendEmail({
  to: input.to,
  subject: `Reserva cancelada — ${input.condominiumName || 'Lar em Dia'}`,
  html: reservationEmailFrame('Sua reserva foi cancelada', input.name,
    `<p>A reserva abaixo, no condomínio <strong>${escapeHtml(input.condominiumName)}</strong>, foi cancelada automaticamente porque a taxa não foi paga até o prazo definido pela administração:</p>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Espaço: <strong>${escapeHtml(input.spaceName)}</strong><br/>
        Data da reserva: <strong>${escapeHtml(input.reservationDay)}</strong><br/>
        Taxa: <strong>${escapeHtml(input.amount)}</strong>
      </p>
      <p>O boleto também foi cancelado e não deve ser pago. O horário voltou a ficar livre.</p>`,
    'Abrir o Lar em Dia', 'Dúvidas? Fale com a administração do condomínio.'),
});

// Caixa de e-mail comercial que recebe os contatos do formulário "Fale com
// a gente" da landing page — condomínio interessado em contratar, ainda
// sem conta no sistema.
const LEAD_NOTIFICATION_EMAIL = 'laremdia.condominio@gmail.com';

export const sendLeadNotificationEmail = (lead: {
  name: string; condominiumName: string; email: string; phone: string; message: string;
  city?: string; profile?: string; condominiumCount?: string; unitCount?: string; featuresOfInterest?: string;
  referralSource?: string; referralCondominium?: string;
}) => sendEmail({
  to: LEAD_NOTIFICATION_EMAIL,
  subject: `Novo contato pelo site — ${lead.condominiumName}`,
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Novo contato pelo site</h2>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px">
        Nome: <strong>${escapeHtml(lead.name)}</strong><br/>
        Condomínio: <strong>${escapeHtml(lead.condominiumName)}</strong><br/>
        E-mail: <strong>${escapeHtml(lead.email)}</strong><br/>
        WhatsApp: <strong>${escapeHtml(lead.phone || 'não informado')}</strong><br/>
        ${lead.city ? `Cidade: <strong>${escapeHtml(lead.city)}</strong><br/>` : ''}
        ${lead.profile ? `Perfil: <strong>${escapeHtml(lead.profile)}</strong><br/>` : ''}
        ${lead.condominiumCount ? `Nº de condomínios: <strong>${escapeHtml(lead.condominiumCount)}</strong><br/>` : ''}
        ${lead.unitCount ? `Unidades (aprox.): <strong>${escapeHtml(lead.unitCount)}</strong><br/>` : ''}
        ${lead.featuresOfInterest ? `Interesse: <strong>${escapeHtml(lead.featuresOfInterest)}</strong><br/>` : ''}
        ${lead.referralSource ? `Como conheceu: <strong>${escapeHtml(lead.referralSource)}</strong><br/>` : ''}
        ${lead.referralCondominium ? `Condomínio que indicou: <strong>${escapeHtml(lead.referralCondominium)}</strong>` : ''}
      </p>
      ${lead.message ? `<p>${escapeHtml(lead.message)}</p>` : ''}
    </div></body></html>`,
});

export const sendPillQuestionEmail = ({ question, email }: { question: string; email: string }) => sendEmail({
  to: LEAD_NOTIFICATION_EMAIL,
  subject: 'Nova pergunta nas Pílulas do Condomínio',
  html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#17283e;line-height:1.5">
    <div style="max-width:560px;margin:auto;padding:28px;border:1px solid #e4e9ee;border-radius:12px">
      <h2 style="margin-top:0">Nova pergunta pelo site</h2>
      <p style="background:#f5f7fb;border-radius:8px;padding:14px 16px;white-space:pre-wrap">${escapeHtml(question)}</p>
      <p>E-mail para retorno: <strong>${escapeHtml(email || 'não informado')}</strong></p>
    </div></body></html>`,
});

const escapeHtml = (value: string) => value.replace(/[&<>'"]/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
}[char] || char));
