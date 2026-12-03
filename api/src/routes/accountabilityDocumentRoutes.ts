import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { authenticate, authorize } from '../middleware/auth';
import { requireFeature } from '../middleware/requireFeature';
import { asyncHandler } from '../middleware/asyncHandler';
import { query, withTransaction } from '../db';
import { logAudit } from '../services/auditService';
import { uploadCondoFile, downloadCondoFile, deleteCondoFile, DriveNotConnectedError } from '../services/googleDriveService';
import { parseFiscalDocumentText } from '../services/fiscalDocumentParser';
import { DOC_TYPE_LABELS, defaultAttachmentKind } from '../services/accountabilityDocumentService';

// "Comprovantes do mês" da prestação de contas: o síndico/subsíndico guarda
// nota fiscal, recibo, comprovante de pagamento etc. na hora em que recebe, e
// no fechamento do mês cada comprovante vira despesa (ou anexo de uma) sem
// redigitar. Enquanto não entra numa despesa, só a gestão vê. Ver
// accountability_documents em schema.sql.
// O index do pdf-parse roda um "modo de depuração" (abre um PDF de exemplo que
// não existe) quando é carregado fora do CommonJS clássico; o módulo interno
// não tem esse efeito colateral.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdf: (buffer: Buffer) => Promise<{ text: string }> = require('pdf-parse/lib/pdf-parse.js');

const router = Router();
router.use(authenticate);
router.use(requireFeature('prestacao_contas'));
router.use(authorize('sindico', 'subsindico'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const receiveFile: RequestHandler = (req, res, next) => upload.single('file')(req, res, error =>
  error ? res.status(400).json({ message: 'Envie o comprovante em PDF, JPG, PNG ou WEBP de até 10 MB.' }) : next());
const MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const DOC_TYPES = Object.keys(DOC_TYPE_LABELS);

const isIsoDate = (value: unknown) => {
  const raw = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
const text = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);

type DocInput = { docType: string; documentDate: string; provider: string; providerDocument: string | null; amountCents: number; description: string | null };
const readInput = (body: any): DocInput | string => {
  const input: DocInput = {
    docType: String(body?.docType || ''),
    documentDate: String(body?.documentDate || ''),
    provider: text(body?.provider, 120),
    providerDocument: text(body?.providerDocument, 30) || null,
    amountCents: Math.round(Number(body?.amountCents)),
    description: text(body?.description, 300) || null,
  };
  if (!DOC_TYPES.includes(input.docType)) return 'Escolha o tipo do comprovante.';
  if (!isIsoDate(input.documentDate)) return 'Informe a data do comprovante.';
  if (!input.provider) return 'Informe o fornecedor ou prestador.';
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return 'Informe um valor maior que zero.';
  return input;
};

const COLUMNS = `d.id, d.doc_type, to_char(d.document_date,'YYYY-MM-DD') document_date, to_char(d.reference_month,'YYYY-MM') reference_month,
  d.provider, d.provider_document, d.amount_cents, d.description, d.file_name, d.mime_type, d.file_size, d.expense_id, d.attachment_kind, d.created_at,
  coalesce(u.full_name, u.username) uploaded_by_name,
  to_char(r.reference_month,'YYYY-MM') linked_report_month, e.provider linked_expense_provider, r.id linked_report_id`;
const FROM = `from accountability_documents d
  left join users u on u.id=d.uploaded_by
  left join accountability_expenses e on e.id=d.expense_id
  left join accountability_reports r on r.id=e.report_id`;

// Lista do mês (?referenceMonth=AAAA-MM) ou só os pendentes (?status=pending).
router.get('/', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const month = String(req.query.referenceMonth || '');
  const pendingOnly = req.query.status === 'pending';
  const params: unknown[] = [condo];
  let filter = '';
  if (/^\d{4}-\d{2}$/.test(month)) { params.push(`${month}-01`); filter += ` and d.reference_month=$${params.length}`; }
  if (pendingOnly) filter += ' and d.expense_id is null';
  const result = await query(`select ${COLUMNS} ${FROM} where d.condominium_id=$1${filter} order by d.document_date desc, d.created_at desc`, params);
  const months = await query<{ reference_month: string; total: string; pending: string; amount_cents: string }>(
    `select to_char(reference_month,'YYYY-MM') reference_month, count(*) total, count(*) filter (where expense_id is null) pending, coalesce(sum(amount_cents),0) amount_cents
     from accountability_documents where condominium_id=$1 group by reference_month order by reference_month desc limit 24`, [condo],
  );
  return res.json({ documents: result.rows, months: months.rows.map(row => ({ referenceMonth: row.reference_month, total: Number(row.total), pending: Number(row.pending), amountCents: Number(row.amount_cents) })) });
}));

// Lê uma nota fiscal em PDF e sugere os campos. Não guarda nada.
router.post('/parse', receiveFile, asyncHandler(async (req, res) => {
  if (!req.file || !MIME_TYPES.includes(req.file.mimetype)) return res.status(400).json({ message: 'Envie o comprovante em PDF, JPG, PNG ou WEBP de até 10 MB.' });
  if (req.file.mimetype !== 'application/pdf' || req.file.buffer.subarray(0, 5).toString() !== '%PDF-') {
    return res.json({ suggestion: { found: [] }, readable: false, message: 'Foto ou imagem: não há texto para ler. Preencha os campos.' });
  }
  try {
    const parsed = await pdf(req.file.buffer);
    const suggestion = parseFiscalDocumentText(parsed.text || '');
    return res.json({
      suggestion,
      readable: Boolean((parsed.text || '').trim()),
      message: suggestion.found.length ? `Lido do PDF: ${suggestion.found.join(', ')}. Confira antes de salvar.` : 'Não foi possível ler os dados deste PDF (pode ser uma digitalização). Preencha os campos.',
    });
  } catch {
    return res.json({ suggestion: { found: [] }, readable: false, message: 'Não foi possível ler este PDF. Preencha os campos.' });
  }
}));

router.post('/', receiveFile, asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  if (!req.file || !MIME_TYPES.includes(req.file.mimetype)) return res.status(400).json({ message: 'Anexe o comprovante em PDF, JPG, PNG ou WEBP de até 10 MB.' });
  const input = readInput(req.body);
  if (typeof input === 'string') return res.status(400).json({ message: input });
  const referenceMonth = `${input.documentDate.slice(0, 7)}-01`;
  let driveFileId: string;
  try {
    const fileName = `${DOC_TYPE_LABELS[input.docType]} - ${input.provider} - ${req.file.originalname}`.slice(0, 250);
    driveFileId = await uploadCondoFile(condo, { area: 'prestacaoContas', referenceMonth, fileName, mimeType: req.file.mimetype, buffer: req.file.buffer });
  } catch (error: any) {
    if (error instanceof DriveNotConnectedError) return res.status(400).json({ message: error.message });
    return res.status(502).json({ message: error?.message || 'Falha ao enviar o comprovante para o Google Drive do condomínio.' });
  }
  const created = await query<{ id: string }>(
    `insert into accountability_documents(condominium_id,doc_type,document_date,reference_month,provider,provider_document,amount_cents,description,file_name,mime_type,file_size,drive_file_id,uploaded_by)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [condo, input.docType, input.documentDate, referenceMonth, input.provider, input.providerDocument, input.amountCents, input.description,
      req.file.originalname, req.file.mimetype, req.file.size, driveFileId, req.user?.id],
  );
  await logAudit(req, 'prestacao_contas', 'attachment_uploaded', `Guardou ${DOC_TYPE_LABELS[input.docType].toLowerCase()} de ${input.provider} nos comprovantes do mês`, { entityId: created.rows[0].id });
  const document = await query(`select ${COLUMNS} ${FROM} where d.id=$1`, [created.rows[0].id]);
  return res.status(201).json({ document: document.rows[0], message: 'Comprovante guardado.' });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const input = readInput(req.body);
  if (typeof input === 'string') return res.status(400).json({ message: input });
  const updated = await query(
    `update accountability_documents set doc_type=$1,document_date=$2,reference_month=$3,provider=$4,provider_document=$5,amount_cents=$6,description=$7,updated_at=now()
     where id=$8 and condominium_id=$9 returning id`,
    [input.docType, input.documentDate, `${input.documentDate.slice(0, 7)}-01`, input.provider, input.providerDocument, input.amountCents, input.description, req.params.id, condo],
  );
  if (!updated.rowCount) return res.status(404).json({ message: 'Comprovante não encontrado.' });
  await logAudit(req, 'prestacao_contas', 'updated', `Editou o comprovante de ${input.provider}`, { entityId: req.params.id });
  const document = await query(`select ${COLUMNS} ${FROM} where d.id=$1`, [req.params.id]);
  return res.json({ document: document.rows[0], message: 'Comprovante atualizado.' });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const current = await query<{ expense_id: string | null; drive_file_id: string; provider: string }>(`select expense_id, drive_file_id, provider from accountability_documents where id=$1 and condominium_id=$2`, [req.params.id, condo]);
  const doc = current.rows[0];
  if (!doc) return res.status(404).json({ message: 'Comprovante não encontrado.' });
  if (doc.expense_id) return res.status(409).json({ message: 'Este comprovante já está numa prestação de contas. Retire-o da despesa antes de excluir.' });
  await query(`delete from accountability_documents where id=$1`, [req.params.id]);
  const stillUsed = await query(`select 1 from accountability_expense_attachments where condominium_id=$1 and drive_file_id=$2 limit 1`, [condo, doc.drive_file_id]);
  if (!stillUsed.rowCount) await deleteCondoFile(condo, doc.drive_file_id);
  await logAudit(req, 'prestacao_contas', 'attachment_deleted', `Excluiu o comprovante de ${doc.provider}`, { entityId: req.params.id });
  return res.status(204).send();
}));

router.get('/:id/file', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const result = await query<{ file_name: string; mime_type: string; drive_file_id: string }>(`select file_name, mime_type, drive_file_id from accountability_documents where id=$1 and condominium_id=$2`, [req.params.id, condo]);
  const file = result.rows[0];
  if (!file) return res.status(404).json({ message: 'Comprovante não encontrado.' });
  let content: Buffer;
  try { content = await downloadCondoFile(condo, file.drive_file_id); }
  catch (error: any) { return res.status(502).json({ message: error?.message || 'Falha ao buscar o comprovante no Google Drive.' }); }
  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.file_name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(content);
}));

// Usa o comprovante como anexo de uma despesa (recibo ou comprovante). O
// anexo aponta para o mesmo arquivo do Drive — nada é reenviado. Se a vaga já
// tinha outro arquivo, ele é solto (volta para "aguardando" se também for um
// comprovante do mês; senão é apagado do Drive).
router.post('/:id/link', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const expenseId = String(req.body?.expenseId || '');
  const docResult = await query<any>(`select * from accountability_documents where id=$1 and condominium_id=$2`, [req.params.id, condo]);
  const doc = docResult.rows[0];
  if (!doc) return res.status(404).json({ message: 'Comprovante não encontrado.' });
  const kind = req.body?.kind === 'proof' || req.body?.kind === 'receipt' ? req.body.kind : defaultAttachmentKind(doc.doc_type);
  const expenseResult = await query<{ id: string; reference_month: string; provider: string }>(
    `select e.id, a.reference_month::text reference_month, e.provider from accountability_expenses e join accountability_reports a on a.id=e.report_id where e.id=$1 and a.condominium_id=$2`,
    [expenseId, condo],
  );
  const expense = expenseResult.rows[0];
  if (!expense) return res.status(404).json({ message: 'Despesa não encontrada.' });

  const toDelete = await withTransaction(async client => {
    let orphan: string | null = null;
    // Já era anexo de outra despesa/vaga: tira de lá.
    if (doc.expense_id && (doc.expense_id !== expense.id || doc.attachment_kind !== kind)) {
      await client.query(`delete from accountability_expense_attachments where expense_id=$1 and kind=$2 and drive_file_id=$3`, [doc.expense_id, doc.attachment_kind, doc.drive_file_id]);
    }
    // A vaga de destino tinha outro arquivo.
    const previous = await client.query(`select drive_file_id from accountability_expense_attachments where expense_id=$1 and kind=$2`, [expense.id, kind]);
    const previousId: string | null = (previous.rows[0] as { drive_file_id?: string } | undefined)?.drive_file_id || null;
    if (previousId && previousId !== doc.drive_file_id) {
      const released = await client.query(`update accountability_documents set expense_id=null, attachment_kind=null, updated_at=now() where condominium_id=$1 and drive_file_id=$2`, [condo, previousId]);
      if (!released.rowCount) orphan = previousId;
    }
    await client.query(
      `insert into accountability_expense_attachments(expense_id,kind,condominium_id,reference_month,file_name,mime_type,file_size,content,drive_file_id,uploaded_by,drive_condo_owned)
       values($1,$2,$3,$4,$5,$6,$7,null,$8,$9,true)
       on conflict(expense_id,kind) do update set file_name=excluded.file_name,mime_type=excluded.mime_type,file_size=excluded.file_size,content=null,
         drive_file_id=excluded.drive_file_id,uploaded_by=excluded.uploaded_by,drive_condo_owned=true,created_at=now()`,
      [expense.id, kind, condo, expense.reference_month, doc.file_name, doc.mime_type, doc.file_size, doc.drive_file_id, req.user?.id],
    );
    await client.query(`update accountability_documents set expense_id=$1, attachment_kind=$2, updated_at=now() where id=$3`, [expense.id, kind, doc.id]);
    return orphan;
  });
  if (toDelete) await deleteCondoFile(condo, toDelete);
  await logAudit(req, 'prestacao_contas', 'attachment_uploaded', `Usou o comprovante de ${doc.provider} como ${kind === 'proof' ? 'comprovante de pagamento' : 'recibo'} da despesa de ${expense.provider}`, { entityId: expense.id });
  return res.json({ message: 'Comprovante anexado à despesa.' });
}));

// Tira o comprovante da despesa; ele volta para "aguardando prestação".
router.post('/:id/unlink', asyncHandler(async (req, res) => {
  const condo = req.user?.condominiumId as string;
  const docResult = await query<any>(`select * from accountability_documents where id=$1 and condominium_id=$2`, [req.params.id, condo]);
  const doc = docResult.rows[0];
  if (!doc) return res.status(404).json({ message: 'Comprovante não encontrado.' });
  if (doc.expense_id) {
    await withTransaction(async client => {
      await client.query(`delete from accountability_expense_attachments where expense_id=$1 and kind=$2 and drive_file_id=$3`, [doc.expense_id, doc.attachment_kind, doc.drive_file_id]);
      await client.query(`update accountability_documents set expense_id=null, attachment_kind=null, updated_at=now() where id=$1`, [doc.id]);
    });
    await logAudit(req, 'prestacao_contas', 'attachment_deleted', `Retirou o comprovante de ${doc.provider} da despesa`, { entityId: doc.expense_id });
  }
  return res.json({ message: 'Comprovante retirado da despesa. Ele voltou para "aguardando prestação".' });
}));

export default router;
