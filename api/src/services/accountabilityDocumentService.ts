import { query } from '../db';
import { deleteCondoFile } from './googleDriveService';

// Um arquivo do Drive pode ser, ao mesmo tempo, um "comprovante do mês"
// (accountability_documents) e o anexo de uma despesa da prestação
// (accountability_expense_attachments) — o comprovante vira anexo sem
// reenviar o arquivo. Quando o anexo é trocado ou excluído, o arquivo só pode
// ser apagado do Drive se nenhum comprovante do mês apontar para ele; se
// apontar, o comprovante apenas volta para "aguardando prestação".
export const releaseAttachmentFile = async (condominiumId: string, driveFileId: string | null | undefined) => {
  if (!driveFileId) return;
  const released = await query(
    `update accountability_documents set expense_id=null, attachment_kind=null, updated_at=now()
     where condominium_id=$1 and drive_file_id=$2`,
    [condominiumId, driveFileId],
  );
  const stillReferenced = await query(`select 1 from accountability_documents where condominium_id=$1 and drive_file_id=$2 limit 1`, [condominiumId, driveFileId]);
  if (!released.rowCount && !stillReferenced.rowCount) await deleteCondoFile(condominiumId, driveFileId);
};

export const DOC_TYPE_LABELS: Record<string, string> = {
  nota_fiscal: 'Nota fiscal',
  recibo: 'Recibo',
  comprovante_pagamento: 'Comprovante de pagamento',
  orcamento: 'Orçamento',
  outro: 'Outro',
};

// Nota fiscal, recibo, orçamento e outros entram como "recibo" da despesa;
// comprovante de pagamento entra como "comprovante".
export const defaultAttachmentKind = (docType: string): 'receipt' | 'proof' => docType === 'comprovante_pagamento' ? 'proof' : 'receipt';
