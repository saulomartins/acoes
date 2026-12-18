import { randomUUID } from 'crypto';
import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { requireFeature } from '../middleware/requireFeature';
import { asyncHandler } from '../middleware/asyncHandler';
import { query, withTransaction } from '../db';
import { logAudit } from '../services/auditService';
import { notifyUsers } from '../services/notificationService';
import { localDateParts, localDayKey, localMinutesOfDay, localMidnightUtc } from '../services/timezone';
import multer from 'multer';
import { buildGuestTemplate, guestRuleError, parseGuestText, parseGuestWorkbook, validateGuests } from '../services/reservationGuests';
import { createInterBoleto } from '../services/interService';
import { sendReservationFeeIssuedEmail } from '../services/emailService';
import { getInterIntegration } from './invoiceRoutes';
import { brDate, cancelReservationInvoice, feeBoletoDescription, feeDueDate, feeLeadTimeError, FEE_DUE_DAYS_BEFORE, MAX_CANCEL_DAYS_BEFORE, MAX_FEE_DESCRIPTION, money, parseSpaceFee, reservationLocalDate } from '../services/reservationFeeService';

const router = Router();
const guestUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
const MAX_CAPACITY = 10000;
const capacityError = (value: unknown) => !Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_CAPACITY;
router.use(authenticate);
router.use(requireFeature('reserva_espacos'));
const manager = (role?: string) => role === 'sindico' || role === 'subsindico';

const activeResident = async (userId:string, condominiumId:string) => {
  const result=await query(`select 1 from users u where u.id=$1 and u.condominium_id=$2 and u.role in ('proprietario','inquilino') and u.login_enabled=true and u.deleted_at is null and exists(select 1 from unit_occupancies uo join units un on un.id=uo.unit_id where uo.user_id=u.id and uo.ended_at is null and un.active=true and un.condominium_id=$2)`,[userId,condominiumId]);
  return Boolean(result.rows[0]);
};
const notifyManagers=async(condominiumId:string,senderId:string,title:string,body:string)=>{const recipients=await query<{id:string}>(`select id from users where condominium_id=$1 and role in ('sindico','subsindico') and login_enabled=true and deleted_at is null and id<>$2`,[condominiumId,senderId]);await notifyUsers({condominiumId,senderId,recipientIds:recipients.rows.map(row=>row.id),title,body,screen:'SpaceReservations'});};

router.get('/',asyncHandler(async(req,res)=>{
  const condominiumId=req.user?.condominiumId;if(!condominiumId)return res.status(400).json({message:'Condomínio obrigatório.'});
  const isManager=manager(req.user?.role);
  const spaces=await query(`select id,name,description,rules,capacity,allows_external_guests,available_from,available_until,reservation_mode,active,created_at,fee_cents,fee_description,fee_required,fee_auto_cancel,fee_cancel_days_before from reservable_spaces where condominium_id=$1 and ($2 or active=true) order by active desc,name`,[condominiumId,isManager]);
  // fee_status: none (sem taxa) | awaiting_approval (boleto sai na aprovação) | pending (boleto em aberto) | overdue | paid | canceled.
  const reservations=await query(`select r.id,r.space_id,r.requested_by,r.starts_at,r.ends_at,r.purpose,r.status,r.review_note,r.cancellation_reason,r.created_at,s.name space_name,coalesce(u.full_name,u.username) requested_by_name,b.name || ' / ' || un.number unit_label,
    r.fee_cents,r.fee_description,r.fee_required,r.fee_auto_cancel,r.fee_cancel_days_before,r.invoice_id,to_char(i.due_date,'YYYY-MM-DD') fee_due_date,i.paid_at fee_paid_at,
    case when r.fee_cents is null then 'none' when i.id is null then 'awaiting_approval' when i.status='paid' or i.paid_at is not null then 'paid' when i.status='canceled' then 'canceled' when i.status='overdue' or i.due_date<current_date then 'overdue' else 'pending' end fee_status,
    coalesce((select jsonb_agg(jsonb_build_object('name',g.name,'document',g.document) order by g.position) from space_reservation_guests g where g.reservation_id=r.id),'[]') guests
    from space_reservations r join reservable_spaces s on s.id=r.space_id join users u on u.id=r.requested_by left join units un on un.id=u.unit_id left join blocks b on b.id=un.block_id left join invoices i on i.id=r.invoice_id and i.deleted_at is null where r.condominium_id=$1 and ($2 or r.requested_by=$3) order by r.starts_at desc`,[condominiumId,isManager,req.user?.id]);
  return res.json({spaces:spaces.rows,reservations:reservations.rows,feeRules:{dueDaysBefore:FEE_DUE_DAYS_BEFORE,maxCancelDaysBefore:MAX_CANCEL_DAYS_BEFORE,maxDescription:MAX_FEE_DESCRIPTION}});
}));

router.get('/availability',asyncHandler(async(req,res)=>{
  const condominiumId=req.user?.condominiumId;const spaceId=String(req.query.spaceId||'');
  const from=new Date(String(req.query.from||new Date().toISOString()));const to=new Date(String(req.query.to||new Date(Date.now()+30*86400000).toISOString()));
  if(!condominiumId||!spaceId||Number.isNaN(from.getTime())||Number.isNaN(to.getTime())||to<=from)return res.status(400).json({message:'Período inválido.'});
  const space=await query(`select id from reservable_spaces where id=$1 and condominium_id=$2 and active=true`,[spaceId,condominiumId]);if(!space.rows[0])return res.status(404).json({message:'Espaço não encontrado.'});
  const occupied=await query(`select id,starts_at,ends_at,status,'reservation' kind,null::text reason from space_reservations where space_id=$1 and status in ('pending','approved') and starts_at<$3 and ends_at>$2 union all select id,starts_at,ends_at,'blocked' status,'block' kind,reason from space_schedule_blocks where space_id=$1 and starts_at<$3 and ends_at>$2 order by starts_at`,[spaceId,from,to]);
  return res.json({occupied:occupied.rows});
}));

router.post('/spaces',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const name=String(req.body?.name||'').trim(),description=String(req.body?.description||'').trim(),rules=String(req.body?.rules||'').trim();const capacity=Number(req.body?.capacity);const allowsExternalGuests=req.body?.allowsExternalGuests;const availableFrom=String(req.body?.availableFrom||'08:00'),availableUntil=String(req.body?.availableUntil||'23:00');const reservationMode=req.body?.reservationMode==='dia_inteiro'?'dia_inteiro':'horario';
  if(name.length<2||name.length>120)return res.status(400).json({message:'O nome deve ter entre 2 e 120 caracteres.'});if(description.length>1000||rules.length>3000)return res.status(400).json({message:'Descrição ou regras excedem o limite.'});if(capacityError(capacity))return res.status(400).json({message:`Informe a capacidade máxima de pessoas do espaço (1 a ${MAX_CAPACITY}).`});if(typeof allowsExternalGuests!=='boolean')return res.status(400).json({message:'Informe se o espaço permite convidados de fora do condomínio.'});if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(availableFrom)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(availableUntil)||availableUntil<=availableFrom)return res.status(400).json({message:'Informe um horário permitido válido.'});
  // Taxa opcional já no cadastro (mesmas regras do PATCH /spaces/:id/fee).
  const fee=parseSpaceFee(req.body);if('error' in fee)return res.status(400).json({message:fee.error});
  if(fee.feeCents&&!(await getInterIntegration(req.user!.condominiumId!)))return res.status(400).json({message:'Para cobrar taxa de reserva, conecte primeiro a conta do Banco Inter do condomínio (Integração bancária). Cadastre o espaço sem taxa ou configure a integração antes.'});
  const result=await query<any>(`insert into reservable_spaces(id,condominium_id,name,description,rules,capacity,allows_external_guests,available_from,available_until,reservation_mode,created_by,fee_cents,fee_description,fee_required,fee_auto_cancel,fee_cancel_days_before) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,[randomUUID(),req.user?.condominiumId,name,description||null,rules||null,capacity,allowsExternalGuests,availableFrom,availableUntil,reservationMode,req.user?.id,fee.feeCents,fee.feeDescription,fee.feeRequired,fee.feeAutoCancel,fee.feeCancelDaysBefore]);await logAudit(req,'reserva_espacos','space_created',`Cadastrou o espaço ${name}${fee.feeCents?` com taxa de reserva de ${money(fee.feeCents)}`:''}`,{entityId:result.rows[0].id});return res.status(201).json({space:result.rows[0]});
}));

router.post('/blocks',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const condominiumId=req.user!.condominiumId!,spaceId=String(req.body?.spaceId||''),startsAt=new Date(req.body?.startsAt),endsAt=new Date(req.body?.endsAt),reason=String(req.body?.reason||'').trim();
  if(!spaceId||Number.isNaN(startsAt.getTime())||Number.isNaN(endsAt.getTime())||endsAt<=startsAt)return res.status(400).json({message:'Informe um período de bloqueio válido.'});if(reason.length<3||reason.length>500)return res.status(400).json({message:'Informe o motivo do bloqueio (3 a 500 caracteres).'});
  const block=await withTransaction(async client=>{await client.query(`select pg_advisory_xact_lock(hashtext($1))`,[spaceId]);const space=await client.query<any>(`select id,name from reservable_spaces where id=$1 and condominium_id=$2`,[spaceId,condominiumId]);if(!space.rows[0])return null;const conflict=await client.query(`select id from space_reservations where space_id=$1 and status in ('pending','approved') and starts_at<$3 and ends_at>$2 limit 1`,[spaceId,startsAt,endsAt]);if(conflict.rows[0])throw Object.assign(new Error('Há uma reserva ou solicitação nesse período. Cancele-a antes de bloquear.'),{status:409});const created=await client.query<any>(`insert into space_schedule_blocks(id,condominium_id,space_id,starts_at,ends_at,reason,created_by) values($1,$2,$3,$4,$5,$6,$7) returning *`,[randomUUID(),condominiumId,spaceId,startsAt,endsAt,reason,req.user?.id]);return {...created.rows[0],space_name:space.rows[0].name};}).catch((error:any)=>{if(error.status)return error;throw error;});if(!block)return res.status(404).json({message:'Espaço não encontrado.'});if(block instanceof Error)return res.status((block as any).status||409).json({message:block.message});
  const blockedDay=(()=>{const p=localDateParts(startsAt);return `${String(p.day).padStart(2,'0')}/${String(p.month).padStart(2,'0')}/${p.year}`;})();
  await logAudit(req,'reserva_espacos','schedule_blocked',`Bloqueou a agenda do espaço ${block.space_name} em ${blockedDay} (motivo: ${reason})`,{entityId:block.id});
  return res.status(201).json({block});
}));

router.delete('/blocks/:id',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{const result=await query(`delete from space_schedule_blocks where id=$1 and condominium_id=$2 returning id`,[req.params.id,req.user?.condominiumId]);if(!result.rows[0])return res.status(404).json({message:'Bloqueio não encontrado.'});await logAudit(req,'reserva_espacos','schedule_unblocked','Removeu um bloqueio da agenda',{entityId:req.params.id});return res.status(204).send();}));

router.patch('/spaces/:id',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const active=typeof req.body?.active==='boolean'?req.body.active:null;const name=req.body?.name===undefined?null:String(req.body.name).trim();
  if(name!==null&&(name.length<2||name.length>120))return res.status(400).json({message:'Nome inválido.'});
  const reservationMode=req.body?.reservationMode===undefined?null:req.body.reservationMode;
  if(reservationMode!==null&&reservationMode!=='dia_inteiro'&&reservationMode!=='horario')return res.status(400).json({message:'Tipo de reserva inválido.'});
  // A capacidade não pode mais ser apagada: só trocada por outro número válido.
  const capacity=req.body?.capacity===undefined?null:Number(req.body.capacity);
  if(capacity!==null&&capacityError(capacity))return res.status(400).json({message:`Informe a capacidade máxima de pessoas do espaço (1 a ${MAX_CAPACITY}).`});
  const allowsExternalGuests=req.body?.allowsExternalGuests===undefined?null:req.body.allowsExternalGuests;
  if(allowsExternalGuests!==null&&typeof allowsExternalGuests!=='boolean')return res.status(400).json({message:'Informe se o espaço permite convidados de fora do condomínio.'});
  const result=await query<any>(`update reservable_spaces set name=coalesce($1,name),description=case when $2::boolean then $3 else description end,rules=case when $4::boolean then $5 else rules end,capacity=coalesce($6,capacity),active=coalesce($7,active),reservation_mode=coalesce($8,reservation_mode),allows_external_guests=coalesce($9,allows_external_guests),updated_at=now() where id=$10 and condominium_id=$11 returning *`,[name,req.body?.description!==undefined,req.body?.description||null,req.body?.rules!==undefined,req.body?.rules||null,capacity,active,reservationMode,allowsExternalGuests,req.params.id,req.user?.condominiumId]);if(!result.rows[0])return res.status(404).json({message:'Espaço não encontrado.'});
  const changes=[capacity!==null?`capacidade ${capacity} pessoa(s)`:'',allowsExternalGuests!==null?(allowsExternalGuests?'aceita convidados externos':'somente moradores'):''].filter(Boolean).join(', ');
  await logAudit(req,'reserva_espacos','space_updated',`Atualizou o espaço ${result.rows[0].name}${changes?` (${changes})`:''}`,{entityId:req.params.id});return res.json({space:result.rows[0]});
}));

// Taxa de reserva do espaço. Vale para as próximas solicitações: cada reserva
// guarda a regra do momento do pedido. Exige a integração com o Banco Inter,
// porque o boleto é gerado e conferido por ela (sem "marcar como pago" à mão).
router.patch('/spaces/:id/fee',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const condominiumId=req.user!.condominiumId!;const fee=parseSpaceFee(req.body);if('error' in fee)return res.status(400).json({message:fee.error});
  if(fee.feeCents&&!(await getInterIntegration(condominiumId)))return res.status(400).json({message:'Para cobrar taxa de reserva, conecte primeiro a conta do Banco Inter do condomínio (Integração bancária). O boleto da taxa é gerado e conferido por ela.'});
  const result=await query<any>(`update reservable_spaces set fee_cents=$1,fee_description=$2,fee_required=$3,fee_auto_cancel=$4,fee_cancel_days_before=$5,updated_at=now() where id=$6 and condominium_id=$7 returning *`,[fee.feeCents,fee.feeDescription,fee.feeRequired,fee.feeAutoCancel,fee.feeCancelDaysBefore,req.params.id,condominiumId]);if(!result.rows[0])return res.status(404).json({message:'Espaço não encontrado.'});
  const summary=fee.feeCents?`taxa de ${money(fee.feeCents)} (${fee.feeDescription}), pagamento ${fee.feeRequired?'obrigatório':'não obrigatório'}${fee.feeAutoCancel?`, cancelamento automático ${fee.feeCancelDaysBefore} dia(s) antes`:fee.feeRequired?', sem cancelamento automático':''}`:'sem taxa';
  await logAudit(req,'reserva_espacos','space_fee_updated',`Definiu a taxa de reserva do espaço ${result.rows[0].name}: ${summary}`,{entityId:req.params.id});return res.json({space:result.rows[0]});
}));

router.patch('/spaces/:id/schedule',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const availableFrom=String(req.body?.availableFrom||''),availableUntil=String(req.body?.availableUntil||'');
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(availableFrom)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(availableUntil)||availableUntil<=availableFrom)return res.status(400).json({message:'Informe um horário diário válido.'});
  const result=await query<any>(`update reservable_spaces set available_from=$1,available_until=$2,updated_at=now() where id=$3 and condominium_id=$4 returning *`,[availableFrom,availableUntil,req.params.id,req.user?.condominiumId]);if(!result.rows[0])return res.status(404).json({message:'Espaço não encontrado.'});await logAudit(req,'reserva_espacos','schedule_updated',`Definiu reservas entre ${availableFrom} e ${availableUntil}`,{entityId:req.params.id});return res.json({space:result.rows[0]});
}));

router.post('/reservations',authorize('proprietario','inquilino'),asyncHandler(async(req,res)=>{
  const condominiumId=req.user!.condominiumId!;if(!(await activeResident(req.user!.id,condominiumId)))return res.status(403).json({message:'Somente moradores ativos vinculados a uma unidade podem reservar.'});
  const spaceId=String(req.body?.spaceId||''),rawStartsAt=new Date(req.body?.startsAt),purpose=String(req.body?.purpose||'').trim();if(!spaceId||Number.isNaN(rawStartsAt.getTime()))return res.status(400).json({message:'Informe um período futuro válido.'});if(purpose.length>500)return res.status(400).json({message:'A finalidade deve ter no máximo 500 caracteres.'});
  const guestList=validateGuests(req.body?.guests);if('error' in guestList)return res.status(400).json({message:guestList.error});const guests=guestList.guests;
  const schedule=await query<any>(`select available_from::text,available_until::text,reservation_mode,capacity,allows_external_guests,fee_cents from reservable_spaces where id=$1 and condominium_id=$2 and active=true`,[spaceId,condominiumId]);if(!schedule.rows[0])return res.status(404).json({message:'Espaço indisponível.'});
  const ruleError=guestRuleError(schedule.rows[0],guests.length);if(ruleError)return res.status(400).json({message:ruleError});
  let startsAt:Date,endsAt:Date;
  if(schedule.rows[0].reservation_mode==='dia_inteiro'){
    // Dia inteiro: o cliente só identifica o dia (via startsAt); o intervalo
    // reservado é sempre o dia local inteiro, calculado no servidor — nunca
    // o que o cliente mandar em endsAt.
    startsAt=localMidnightUtc(rawStartsAt);endsAt=localMidnightUtc(rawStartsAt,1);
    if(endsAt<=new Date())return res.status(400).json({message:'Escolha um dia futuro.'});
  }else{
    endsAt=new Date(req.body?.endsAt);startsAt=rawStartsAt;
    if(Number.isNaN(endsAt.getTime())||startsAt<=new Date()||endsAt<=startsAt)return res.status(400).json({message:'Informe um período futuro válido.'});
    if(endsAt.getTime()-startsAt.getTime()>24*60*60*1000)return res.status(400).json({message:'A reserva não pode ultrapassar 24 horas.'});
    const toMinutes=(value:string)=>{const [hour,minute]=value.slice(0,5).split(':').map(Number);return hour*60+minute;};if(localDayKey(startsAt)!==localDayKey(endsAt)||localMinutesOfDay(startsAt)<toMinutes(schedule.rows[0].available_from)||localMinutesOfDay(endsAt)>toMinutes(schedule.rows[0].available_until))return res.status(400).json({message:`Este espaço pode ser reservado somente entre ${schedule.rows[0].available_from.slice(0,5)} e ${schedule.rows[0].available_until.slice(0,5)}, no mesmo dia.`});
  }
  const leadTimeError=feeLeadTimeError(schedule.rows[0].fee_cents,startsAt);if(leadTimeError)return res.status(400).json({message:leadTimeError});
  const reservation=await withTransaction(async client=>{await client.query(`select pg_advisory_xact_lock(hashtext($1))`,[spaceId]);const space=await client.query<any>(`select id,name,capacity,allows_external_guests,fee_cents,fee_description,fee_required,fee_auto_cancel,fee_cancel_days_before from reservable_spaces where id=$1 and condominium_id=$2 and active=true`,[spaceId,condominiumId]);if(!space.rows[0])throw Object.assign(new Error('Espaço indisponível.'),{status:404});
    // Confere de novo dentro da trava: o síndico pode ter mudado a regra agora.
    const lockedRuleError=guestRuleError(space.rows[0],guests.length);if(lockedRuleError)throw Object.assign(new Error(lockedRuleError),{status:400});
    const lockedLeadTimeError=feeLeadTimeError(space.rows[0].fee_cents,startsAt);if(lockedLeadTimeError)throw Object.assign(new Error(lockedLeadTimeError),{status:400});
    const conflict=await client.query(`select id from space_reservations where space_id=$1 and status in ('pending','approved') and starts_at<$3 and ends_at>$2 union all select id from space_schedule_blocks where space_id=$1 and starts_at<$3 and ends_at>$2 limit 1`,[spaceId,startsAt,endsAt]);if(conflict.rows[0])throw Object.assign(new Error('Este horário já está ocupado ou aguardando aprovação.'),{status:409});const fee=space.rows[0];const created=await client.query<any>(`insert into space_reservations(id,condominium_id,space_id,requested_by,starts_at,ends_at,purpose,fee_cents,fee_description,fee_required,fee_auto_cancel,fee_cancel_days_before) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,[randomUUID(),condominiumId,spaceId,req.user?.id,startsAt,endsAt,purpose||null,fee.fee_cents||null,fee.fee_cents?fee.fee_description:null,Boolean(fee.fee_cents&&fee.fee_required),Boolean(fee.fee_cents&&fee.fee_auto_cancel),fee.fee_cents?fee.fee_cancel_days_before:null]);
    if(guests.length)await client.query(`insert into space_reservation_guests(condominium_id,reservation_id,name,document,position) select $1,$2,g.name,g.document,g.position from jsonb_to_recordset($3::jsonb) as g(name text,document text,position int)`,[condominiumId,created.rows[0].id,JSON.stringify(guests.map((guest,index)=>({...guest,position:index})))]);
    return {...created.rows[0],guests,space_name:space.rows[0].name};}).catch((error:any)=>{if(error.status)return error as Error&{status:number};throw error;});
  if(reservation instanceof Error)return res.status((reservation as any).status).json({message:reservation.message});
  await notifyManagers(condominiumId,req.user!.id,'Nova solicitação de reserva',`${req.user?.fullName||req.user?.username} solicitou o espaço ${reservation.space_name}${guests.length?` com ${guests.length} convidado(s)`:''}.`);await logAudit(req,'reserva_espacos','reservation_requested',`Solicitou uma reserva${guests.length?` com ${guests.length} convidado(s)`:''}`,{entityId:reservation.id});return res.status(201).json({reservation});
}));

// Planilha-modelo da lista de convidados.
router.get('/guests/template',authorize('proprietario','inquilino'),asyncHandler(async(_req,res)=>{
  const buffer=await buildGuestTemplate();
  res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition','attachment; filename="modelo-lista-de-convidados.xlsx"');
  return res.send(buffer);
}));

// Lê a planilha (.xlsx ou .csv) e devolve os convidados para o app conferir e
// juntar à lista. Nada é salvo aqui: a lista só vale ao solicitar a reserva.
router.post('/guests/import',authorize('proprietario','inquilino'),guestUpload.single('file'),asyncHandler(async(req,res)=>{
  if(!req.file)return res.status(400).json({message:'Selecione a planilha de convidados.'});
  const fileName=req.file.originalname||'';
  try{
    const parsed=/\.xlsx$/i.test(fileName)||req.file.buffer.subarray(0,2).toString()==='PK'?await parseGuestWorkbook(req.file.buffer):/\.(csv|txt)$/i.test(fileName)||/^text\//.test(req.file.mimetype)?parseGuestText(req.file.buffer.toString('utf8')):null;
    if(!parsed)return res.status(400).json({message:'Use a planilha-modelo (.xlsx) ou um arquivo .csv.'});
    if(!parsed.guests.length)return res.status(400).json({message:parsed.issues[0]||'Nenhum convidado encontrado. Preencha a coluna "Nome" a partir da linha 2.'});
    return res.json(parsed);
  }catch{return res.status(400).json({message:'Não foi possível ler a planilha. Use a planilha-modelo (.xlsx) ou um arquivo .csv.'});}
}));

const payerColumns=`u.full_name,u.username,u.cpf,u.email,u.phone,u.street,u.address_number,u.address_complement,u.neighborhood,u.city,u.state,u.postal_code,u.unit`;
const payerIncomplete=(p:any)=>!p.full_name||!p.cpf||!p.street||!p.address_number||!p.neighborhood||!p.city||!p.state||!p.postal_code;

// Aprovação de reserva com taxa: gera o boleto (Inter) vencendo 10 dias antes
// da data. Tudo que pode barrar a emissão é conferido ANTES de aprovar; se o
// Inter recusar mesmo assim, a aprovação é desfeita e a reserva volta a
// "Aguardando aprovação" — nunca fica aprovada sem boleto.
router.patch('/reservations/:id/review',authorize('sindico','subsindico'),asyncHandler(async(req,res)=>{
  const status=String(req.body?.status||'');const note=String(req.body?.note||'').trim();if(!['approved','rejected'].includes(status))return res.status(400).json({message:'Decisão inválida.'});if(status==='rejected'&&(note.length<3||note.length>500))return res.status(400).json({message:'Informe a justificativa da rejeição (3 a 500 caracteres).'});
  const condominiumId=req.user!.condominiumId!;
  let integration:Awaited<ReturnType<typeof getInterIntegration>>=null;
  if(status==='approved'){
    const pre=await query<any>(`select r.fee_cents,r.starts_at,${payerColumns} from space_reservations r join users u on u.id=r.requested_by where r.id=$1 and r.condominium_id=$2 and r.status='pending'`,[req.params.id,condominiumId]);
    const row=pre.rows[0];
    if(row?.fee_cents){
      if(feeLeadTimeError(row.fee_cents,new Date(row.starts_at)))return res.status(400).json({message:`Não dá mais para aprovar: o boleto da taxa venceria em ${brDate(feeDueDate(new Date(row.starts_at)))}, que já passou (vence sempre ${FEE_DUE_DAYS_BEFORE} dias antes da reserva). Rejeite com uma justificativa.`});
      if(payerIncomplete(row))return res.status(400).json({message:`Para gerar o boleto da taxa, complete nome, CPF e endereço de ${row.full_name||row.username} em Pessoas e aprove de novo.`});
      integration=await getInterIntegration(condominiumId);
      if(!integration)return res.status(400).json({message:'A integração com o Banco Inter não está configurada: sem ela não dá para gerar o boleto da taxa.'});
    }
  }
  const reservation=await withTransaction(async client=>{const current=await client.query<any>(`select r.*,s.name space_name from space_reservations r join reservable_spaces s on s.id=r.space_id where r.id=$1 and r.condominium_id=$2 and r.status='pending' for update`,[req.params.id,req.user?.condominiumId]);if(!current.rows[0])return null;if(status==='approved'){await client.query(`select pg_advisory_xact_lock(hashtext($1))`,[current.rows[0].space_id]);const conflict=await client.query(`select id from space_reservations where space_id=$1 and id<>$2 and status='approved' and starts_at<$4 and ends_at>$3 limit 1`,[current.rows[0].space_id,req.params.id,current.rows[0].starts_at,current.rows[0].ends_at]);if(conflict.rows[0])throw Object.assign(new Error('Outro horário aprovado entrou em conflito com esta solicitação.'),{status:409});}const updated=await client.query<any>(`update space_reservations set status=$1,review_note=$2,reviewed_by=$3,reviewed_at=now(),updated_at=now() where id=$4 returning *`,[status,note||null,req.user?.id,req.params.id]);return {...updated.rows[0],space_name:current.rows[0].space_name};});if(!reservation)return res.status(409).json({message:'Solicitação não encontrada ou já analisada.'});
  if(status==='approved'&&reservation.fee_cents){
    const startsAt=new Date(reservation.starts_at);const dueDate=feeDueDate(startsAt);
    const payer=(await query<any>(`select ${payerColumns} from users u where u.id=$1`,[reservation.requested_by])).rows[0];
    let boleto:Awaited<ReturnType<typeof createInterBoleto>>|null=null;let failure='';
    try{
      // Sem multa, juros nem desconto: só os campos do pagador e o texto do síndico.
      boleto=await createInterBoleto({payerName:payer.full_name||payer.username,payerDocument:payer.cpf,amountCents:reservation.fee_cents,dueDate,description:feeBoletoDescription(reservation.fee_description||'Taxa de reserva',startsAt),payerEmail:payer.email,payerPhone:payer.phone,payerStreet:payer.street,payerNumber:payer.address_number,payerComplement:payer.address_complement,payerNeighborhood:payer.neighborhood,payerCity:payer.city,payerState:payer.state,payerPostalCode:payer.postal_code,payerUnit:payer.unit},integration);
      if(!boleto.externalId)failure='A integração com o Banco Inter está incompleta.';
    }catch(error:any){failure=error?.message||'O Banco Inter não respondeu.';}
    if(failure||!boleto){
      await query(`update space_reservations set status='pending',reviewed_by=null,reviewed_at=null,review_note=null,updated_at=now() where id=$1 and status='approved' and invoice_id is null`,[reservation.id]);
      return res.status(502).json({message:`O boleto da taxa não foi gerado, então a reserva continua aguardando aprovação. Motivo: ${failure}`});
    }
    const invoiceId=randomUUID();
    await withTransaction(async client=>{await client.query(`insert into invoices(id,condominium_id,user_id,amount_cents,due_date,status,provider,external_id,digitable_line,pdf_url,invoice_type,space_reservation_id,notes) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'reservation',$11,$12)`,[invoiceId,condominiumId,reservation.requested_by,reservation.fee_cents,dueDate,boleto!.status==='processing'?'issued':'pending_provider',boleto!.provider,boleto!.externalId,boleto!.digitableLine,boleto!.pdfUrl,reservation.id,`${reservation.fee_description} — ${reservation.space_name} em ${brDate(reservationLocalDate(startsAt))}`]);await client.query(`update space_reservations set invoice_id=$1,updated_at=now() where id=$2`,[invoiceId,reservation.id]);});
    reservation.invoice_id=invoiceId;
    const day=brDate(reservationLocalDate(startsAt));
    await notifyUsers({condominiumId,senderId:req.user?.id,recipientIds:[reservation.requested_by],title:reservation.fee_required?'Reserva aprovada: falta o pagamento':'Reserva aprovada',body:reservation.fee_required?`${reservation.space_name} em ${day}: aprovada. Pague o boleto de ${money(reservation.fee_cents)} (${reservation.fee_description}) até ${brDate(dueDate)} para confirmar a reserva. Ele está em Meus boletos.`:`${reservation.space_name} em ${day}: reserva confirmada. O boleto de ${money(reservation.fee_cents)} (${reservation.fee_description}) vence em ${brDate(dueDate)} e está em Meus boletos.`,screen:'SpaceReservations'});
    if(payer.email)await sendReservationFeeIssuedEmail({to:payer.email,name:payer.full_name||payer.username,spaceName:reservation.space_name,reservationDay:day,amount:money(reservation.fee_cents),description:reservation.fee_description||'',dueDate:brDate(dueDate),required:reservation.fee_required}).catch(error=>console.error('reservation fee issued email failed',{reservationId:reservation.id,error}));
    await logAudit(req,'reserva_espacos','reservation_approved',`Aprovou uma reserva e gerou o boleto da taxa (${money(reservation.fee_cents)}, vencimento ${brDate(dueDate)})`,{entityId:req.params.id});
    return res.json({reservation,message:`Reserva aprovada. Boleto de ${money(reservation.fee_cents)} gerado com vencimento em ${brDate(dueDate)}.`});
  }
  await notifyUsers({condominiumId,senderId:req.user?.id,recipientIds:[reservation.requested_by],title:status==='approved'?'Reserva aprovada':'Reserva não aprovada',body:status==='approved'?`${reservation.space_name}: sua reserva foi confirmada.`:`${reservation.space_name}: sua solicitação foi rejeitada. Justificativa: ${note}`,screen:'SpaceReservations'});await logAudit(req,'reserva_espacos',`reservation_${status}`,'Analisou uma solicitação de reserva',{entityId:req.params.id});return res.json({reservation});
}));

router.patch('/reservations/:id/cancel',asyncHandler(async(req,res)=>{
  const isManager=manager(req.user?.role);const result=await query<any>(`update space_reservations set status='canceled',updated_at=now() where id=$1 and condominium_id=$2 and status in ('pending','approved') and ($3 or requested_by=$4) returning *`,[req.params.id,req.user?.condominiumId,isManager,req.user?.id]);if(!result.rows[0])return res.status(409).json({message:'Reserva não encontrada ou não pode mais ser cancelada.'});
  const space=await query<{name:string}>(`select name from reservable_spaces where id=$1`,[result.rows[0].space_id]);const spaceName=space.rows[0]?.name||'espaço reservado';
  // Taxa: boleto em aberto é cancelado no Inter; boleto já pago fica como está
  // e o reembolso é feito fora do sistema (a administração é avisada).
  let feeNote='';
  if(result.rows[0].invoice_id){
    const outcome=await cancelReservationInvoice(result.rows[0].invoice_id,isManager?'Reserva cancelada pela administração':'Reserva cancelada pelo morador',getInterIntegration);
    const amount=money(result.rows[0].fee_cents||0);
    if(outcome==='paid'){feeNote=`A taxa de ${amount} já tinha sido paga: o reembolso, se houver, é feito fora do sistema.`;await notifyManagers(req.user!.condominiumId!,req.user!.id,'Reserva paga foi cancelada',`A reserva de ${spaceName} (${brDate(reservationLocalDate(new Date(result.rows[0].starts_at)))}) foi cancelada depois do pagamento da taxa de ${amount}. Combine o reembolso com o morador fora do sistema.`);}
    else if(outcome==='failed'){feeNote='Não foi possível cancelar o boleto da taxa no Banco Inter: cancele-o manualmente no banco.';await notifyManagers(req.user!.condominiumId!,req.user!.id,'Cancele o boleto da reserva no banco',`A reserva de ${spaceName} foi cancelada, mas o boleto da taxa de ${amount} não pôde ser cancelado no Banco Inter. Cancele-o manualmente para que não seja pago.`);}
    else if(outcome==='canceled')feeNote='O boleto da taxa também foi cancelado.';
  }
  if(isManager)await notifyUsers({condominiumId:req.user!.condominiumId!,senderId:req.user?.id,recipientIds:[result.rows[0].requested_by],title:'Reserva cancelada',body:`A administração cancelou sua reserva de ${spaceName}.${feeNote&&!feeNote.startsWith('Não foi')?` ${feeNote}`:''}`,screen:'SpaceReservations'});else await notifyManagers(req.user!.condominiumId!,req.user!.id,'Reserva cancelada pelo morador',`${req.user?.fullName||req.user?.username} cancelou uma reserva de ${spaceName}.`);
  await logAudit(req,'reserva_espacos','reservation_canceled',`Cancelou uma reserva${feeNote?` (${feeNote})`:''}`,{entityId:req.params.id});return res.json({reservation:result.rows[0],message:feeNote||undefined});
}));

export default router;
