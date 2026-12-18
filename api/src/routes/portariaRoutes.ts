// Portaria (18/12/2026). Perfil porteiro, só na web (o app da loja continua
// só para moradores). Tudo aqui exige o módulo 'portaria' ligado.
//
//   - Reservas: hoje / próximos 7 dias, SOMENTE LEITURA, só as aprovadas, sem
//     nenhum valor — o porteiro vê se está "liberada" ou "aguardando pagamento".
//   - Encomendas: o porteiro registra a chegada para uma unidade; os moradores
//     da unidade são avisados (push, aviso no app e e-mail). Na retirada, ele
//     registra quem retirou e os moradores são avisados de novo.
//   - Porteiros: cadastrados pelo síndico/subsíndico aqui mesmo, sem CPF nem
//     unidade. Cada um tem o próprio login (e-mail ou nome de usuário) e o
//     acesso inicial segue o mesmo link/senha temporária de 72 h das pessoas.
import bcrypt from 'bcrypt';
import { randomBytes, randomUUID } from 'crypto';
import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { requireFeature } from '../middleware/requireFeature';
import { asyncHandler } from '../middleware/asyncHandler';
import { query } from '../db';
import { logAudit } from '../services/auditService';
import { notifyUsers } from '../services/notificationService';
import { issueAccessCredential } from '../services/credentialService';
import { sendPackageArrivedEmail } from '../services/emailService';
import { localMidnightUtc } from '../services/timezone';

const router = Router();
router.use(authenticate);
router.use(authorize('porteiro', 'sindico', 'subsindico'));
router.use(requireFeature('portaria'));

const MAX_DESCRIPTION = 120;

// ---------------------------------------------------------------- Reservas
router.get('/reservations', asyncHandler(async (req, res) => {
  const condominiumId = req.user!.condominiumId!;
  const days = req.query.range === 'two_weeks' ? 14 : req.query.range === 'week' ? 7 : 1;
  const enabled = await query<{ enabled: boolean }>(`select reserva_espacos as enabled from condominium_features where condominium_id=$1`, [condominiumId]);
  if (enabled.rows[0] && !enabled.rows[0].enabled) return res.json({ reservationsEnabled: false, reservations: [] });
  const from = localMidnightUtc(new Date());
  const to = localMidnightUtc(new Date(), days);
  const result = await query(
    `select r.id, s.name space_name, r.starts_at, r.ends_at, r.purpose,
            coalesce(u.full_name,u.username) requester_name, b.name || ' / ' || un.number unit_label,
            case when r.fee_required and r.fee_cents is not null and not coalesce(i.status='paid' or i.paid_at is not null,false) then 'aguardando_pagamento' else 'liberada' end access_status,
            coalesce((select jsonb_agg(jsonb_build_object('name',g.name,'document',g.document) order by g.position) from space_reservation_guests g where g.reservation_id=r.id),'[]') guests
     from space_reservations r
     join reservable_spaces s on s.id=r.space_id
     join users u on u.id=r.requested_by
     left join units un on un.id=u.unit_id left join blocks b on b.id=un.block_id
     left join invoices i on i.id=r.invoice_id and i.deleted_at is null
     where r.condominium_id=$1 and r.status='approved' and r.starts_at < $3 and r.ends_at > $2
     order by r.starts_at, s.name`,
    [condominiumId, from, to],
  );
  return res.json({ reservationsEnabled: true, from, to, reservations: result.rows });
}));

// ---------------------------------------------------------------- Encomendas
// Unidades com os moradores atuais, para o porteiro escolher o destino.
router.get('/units', asyncHandler(async (req, res) => {
  const result = await query(
    `select un.id, coalesce(b.name || ' / ', '') || un.number label,
            coalesce((select jsonb_agg(coalesce(u.full_name,u.username) order by u.full_name)
                      from unit_occupancies uo join users u on u.id=uo.user_id
                      where uo.unit_id=un.id and uo.ended_at is null and u.deleted_at is null and u.role in ('proprietario','inquilino')),'[]') residents
     from units un left join blocks b on b.id=un.block_id
     where un.condominium_id=$1 and un.active=true
     order by b.name nulls first, un.number`,
    [req.user!.condominiumId],
  );
  return res.json({ units: result.rows });
}));

const unitResidents = (unitId: string) => query<{ id: string; email: string | null; name: string }>(
  `select u.id, u.email, coalesce(u.full_name,u.username) name
   from unit_occupancies uo join users u on u.id=uo.user_id
   where uo.unit_id=$1 and uo.ended_at is null and u.deleted_at is null and u.login_enabled=true and u.role in ('proprietario','inquilino')`,
  [unitId],
);

router.get('/packages', asyncHandler(async (req, res) => {
  const status = ['aguardando_retirada', 'retirada', 'cancelada'].includes(String(req.query.status)) ? String(req.query.status) : null;
  const result = await query(
    `select p.id, p.unit_id, coalesce(b.name || ' / ', '') || un.number unit_label, p.description, p.carrier, p.recipient_name, p.status,
            p.received_at, coalesce(rb.full_name, rb.username) received_by_name, p.notified_count,
            p.picked_up_at, p.picked_up_by_name, coalesce(db.full_name, db.username) delivered_by_name, p.cancel_reason
     from portaria_packages p
     join units un on un.id=p.unit_id left join blocks b on b.id=un.block_id
     left join users rb on rb.id=p.received_by left join users db on db.id=p.delivered_by
     where p.condominium_id=$1 and ($2::text is null or p.status=$2)
     order by (p.status='aguardando_retirada') desc, p.received_at desc
     limit 300`,
    [req.user!.condominiumId, status],
  );
  return res.json({ packages: result.rows });
}));

router.post('/packages', asyncHandler(async (req, res) => {
  const condominiumId = req.user!.condominiumId!;
  const unitId = String(req.body?.unitId || '');
  const description = String(req.body?.description || '').trim().replace(/\s+/g, ' ');
  const carrier = String(req.body?.carrier || '').trim().slice(0, 80) || null;
  const recipientName = String(req.body?.recipientName || '').trim().slice(0, 120) || null;
  if (!unitId) return res.status(400).json({ message: 'Escolha a unidade da encomenda.' });
  if (description.length < 2 || description.length > MAX_DESCRIPTION) return res.status(400).json({ message: `Descreva a encomenda (2 a ${MAX_DESCRIPTION} caracteres). Ex.: caixa média, envelope, pacote Mercado Livre.` });
  const unit = await query<{ label: string; condominium_name: string }>(
    `select coalesce(b.name || ' / ', '') || un.number label, c.name condominium_name from units un left join blocks b on b.id=un.block_id join condominiums c on c.id=un.condominium_id where un.id=$1 and un.condominium_id=$2 and un.active=true`,
    [unitId, condominiumId],
  );
  if (!unit.rows[0]) return res.status(400).json({ message: 'Unidade inválida para o condomínio.' });
  const residents = (await unitResidents(unitId)).rows;
  const created = await query<any>(
    `insert into portaria_packages(id,condominium_id,unit_id,description,carrier,recipient_name,received_by,notified_count) values($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [randomUUID(), condominiumId, unitId, description, carrier, recipientName, req.user!.id, residents.length],
  );
  const when = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
  if (residents.length) {
    await notifyUsers({
      condominiumId, senderId: req.user!.id, recipientIds: residents.map(r => r.id),
      title: 'Chegou uma encomenda',
      body: `Uma encomenda para a unidade ${unit.rows[0].label} chegou na portaria (${description}${carrier ? `, ${carrier}` : ''}). Retire na portaria.`,
      screen: 'Communications',
    });
    for (const resident of residents.filter(r => r.email)) {
      await sendPackageArrivedEmail({ to: resident.email as string, name: resident.name, condominiumName: unit.rows[0].condominium_name, unitLabel: unit.rows[0].label, description, carrier, recipientName, receivedAt: when })
        .catch(error => console.error('package email failed', { packageId: created.rows[0].id, error }));
    }
  }
  await logAudit(req, 'portaria', 'package_received', `Registrou encomenda para ${unit.rows[0].label}: ${description}`, { entityId: created.rows[0].id });
  return res.status(201).json({
    package: created.rows[0],
    message: residents.length
      ? `Encomenda registrada. ${residents.length} morador(es) da unidade ${unit.rows[0].label} foram avisados.`
      : `Encomenda registrada, mas a unidade ${unit.rows[0].label} não tem morador com acesso ao sistema: avise por outro meio.`,
  });
}));

router.patch('/packages/:id/pickup', asyncHandler(async (req, res) => {
  const pickedUpBy = String(req.body?.pickedUpByName || '').trim().replace(/\s+/g, ' ');
  if (pickedUpBy.length < 2 || pickedUpBy.length > 120) return res.status(400).json({ message: 'Informe o nome de quem retirou a encomenda.' });
  const updated = await query<any>(
    `update portaria_packages set status='retirada', picked_up_at=now(), picked_up_by_name=$1, delivered_by=$2, updated_at=now()
     where id=$3 and condominium_id=$4 and status='aguardando_retirada' returning *`,
    [pickedUpBy, req.user!.id, req.params.id, req.user!.condominiumId],
  );
  const item = updated.rows[0];
  if (!item) return res.status(409).json({ message: 'Encomenda não encontrada ou já retirada.' });
  const residents = (await unitResidents(item.unit_id)).rows;
  await notifyUsers({ condominiumId: item.condominium_id, senderId: req.user!.id, recipientIds: residents.map(r => r.id), title: 'Encomenda retirada', body: `A encomenda "${item.description}" foi retirada na portaria por ${pickedUpBy}.`, screen: 'Communications' });
  await logAudit(req, 'portaria', 'package_picked_up', `Entregou a encomenda "${item.description}" para ${pickedUpBy}`, { entityId: item.id });
  return res.json({ package: item });
}));

// Registro feito por engano (unidade errada, duplicado): cancela com motivo.
router.patch('/packages/:id/cancel', asyncHandler(async (req, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 3 || reason.length > 300) return res.status(400).json({ message: 'Informe o motivo do cancelamento (3 a 300 caracteres).' });
  const updated = await query<any>(
    `update portaria_packages set status='cancelada', cancel_reason=$1, updated_at=now() where id=$2 and condominium_id=$3 and status='aguardando_retirada' returning *`,
    [reason, req.params.id, req.user!.condominiumId],
  );
  if (!updated.rows[0]) return res.status(409).json({ message: 'Encomenda não encontrada ou já retirada.' });
  await logAudit(req, 'portaria', 'package_canceled', `Cancelou o registro da encomenda "${updated.rows[0].description}" (${reason})`, { entityId: updated.rows[0].id });
  return res.json({ package: updated.rows[0] });
}));

// ---------------------------------------------------------------- Porteiros
const staffColumns = `id, username, full_name, email, login_enabled, deleted_at is null as active, created_at,
  (select max(rt.created_at) from refresh_tokens rt where rt.user_id=users.id) last_login_at`;

router.get('/staff', authorize('sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const result = await query(`select ${staffColumns} from users where condominium_id=$1 and role='porteiro' order by deleted_at nulls first, full_name`, [req.user!.condominiumId]);
  return res.json({ staff: result.rows });
}));

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._@-]{2,79}$/;

router.post('/staff', authorize('sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const condominiumId = req.user!.condominiumId!;
  const fullName = String(req.body?.fullName || '').trim().replace(/\s+/g, ' ');
  const email = String(req.body?.email || '').trim().toLowerCase() || null;
  const username = (String(req.body?.username || '').trim().toLowerCase() || email || '');
  if (fullName.length < 3 || fullName.length > 120) return res.status(400).json({ message: 'Informe o nome completo do porteiro.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'E-mail inválido.' });
  if (!username) return res.status(400).json({ message: 'Informe o e-mail do porteiro (vira o login) ou um nome de usuário.' });
  if (!USERNAME_PATTERN.test(username)) return res.status(400).json({ message: 'Nome de usuário inválido: use de 3 a 80 letras minúsculas, números, ponto, hífen ou @, sem espaços.' });
  const taken = await query(`select id from users where unaccent(lower(username)) = unaccent($1)`, [username]);
  if (taken.rows[0]) return res.status(409).json({ message: 'Este login já está em uso. Escolha outro nome de usuário.' });
  const condominium = await query<{ name: string }>(`select name from condominiums where id=$1`, [condominiumId]);
  const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
  const created = await query<any>(
    `insert into users(id,username,password_hash,role,condominium_id,full_name,email,must_change_password) values($1,$2,$3,'porteiro',$4,$5,$6,true) returning id, username, full_name, email`,
    [randomUUID(), username, passwordHash, condominiumId, fullName, email],
  );
  const credential = await issueAccessCredential(
    { id: created.rows[0].id, email, full_name: fullName, username },
    { kind: 'welcome', condominiumName: condominium.rows[0]?.name || '' },
  );
  await logAudit(req, 'portaria', 'staff_created', `Cadastrou o porteiro ${fullName} (login ${username})`, { entityId: created.rows[0].id });
  return res.status(201).json({ staff: created.rows[0], initialPassword: credential.temporaryPassword, emailSent: credential.emailSent, delivery: credential.delivery, credentialExpiresAt: credential.expiresAt });
}));

router.post('/staff/:id/access', authorize('sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const person = await query<any>(`select id, username, full_name, email from users where id=$1 and condominium_id=$2 and role='porteiro' and deleted_at is null`, [req.params.id, req.user!.condominiumId]);
  if (!person.rows[0]) return res.status(404).json({ message: 'Porteiro não encontrado.' });
  const condominium = await query<{ name: string }>(`select name from condominiums where id=$1`, [req.user!.condominiumId]);
  const credential = await issueAccessCredential(person.rows[0], { kind: 'reset', condominiumName: condominium.rows[0]?.name || '', forceTemporaryPassword: req.body?.temporaryPassword === true });
  await logAudit(req, 'portaria', 'staff_access_reset', `Gerou novo acesso para o porteiro ${person.rows[0].full_name || person.rows[0].username}`, { entityId: req.params.id });
  return res.json({ initialPassword: credential.temporaryPassword, emailSent: credential.emailSent, delivery: credential.delivery, credentialExpiresAt: credential.expiresAt });
}));

// Desativar tira o acesso na hora (derruba as sessões); reativar exige gerar
// um acesso novo.
router.patch('/staff/:id', authorize('sindico', 'subsindico'), asyncHandler(async (req, res) => {
  if (typeof req.body?.active !== 'boolean') return res.status(400).json({ message: 'Informe se o porteiro fica ativo.' });
  const active = req.body.active as boolean;
  const updated = await query<any>(
    `update users set deleted_at=case when $1 then null else coalesce(deleted_at,now()) end, login_enabled=$1 where id=$2 and condominium_id=$3 and role='porteiro' returning id, full_name, username`,
    [active, req.params.id, req.user!.condominiumId],
  );
  if (!updated.rows[0]) return res.status(404).json({ message: 'Porteiro não encontrado.' });
  if (!active) await query(`update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null`, [req.params.id]);
  await logAudit(req, 'portaria', active ? 'staff_reactivated' : 'staff_deactivated', `${active ? 'Reativou' : 'Desativou'} o porteiro ${updated.rows[0].full_name || updated.rows[0].username}`, { entityId: req.params.id });
  return res.json({ staff: updated.rows[0] });
}));

export default router;
