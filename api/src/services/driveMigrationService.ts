import { query } from '../db';
import { DriveArea, deletePlatformFile, downloadPlatformFile, getCondoDrive, getCondoFileSize, isPlatformDriveConfigured, uploadCondoFile, DRIVE_NOT_CONNECTED_MESSAGE } from './googleDriveService';

// Todo arquivo do condomínio fica no Google Drive da conta do PRÓPRIO
// condomínio (ver googleDriveService). Esta migração leva para lá o que ainda
// não está:
//  1. arquivos antigos dentro do Postgres (coluna content), de antes de
//     24/10/2026;
//  2. arquivos criados pela conta da plataforma (drive_condo_owned=false), de
//     antes de 03/12/2026 — copiados para a conta do condomínio e só então
//     apagados da conta da plataforma.
//
// Segurança dos dados: um arquivo por vez; a cópia antiga (banco ou
// plataforma) só é apagada depois que o Drive do condomínio confirma o
// arquivo com o MESMO tamanho; qualquer falha deixa aquele arquivo como estava
// (tenta de novo na próxima rodada). Roda ao conectar o Drive, no job diário e
// em "Mover arquivos agora". Idempotente.
export const DRIVE_REQUIRED_MESSAGE = DRIVE_NOT_CONNECTED_MESSAGE;
// Para o morador (anexo de ocorrência), que não fala com o administrador da plataforma.
export const DRIVE_REQUIRED_RESIDENT_MESSAGE = 'O envio de anexos ainda não está disponível neste condomínio. Registre a ocorrência sem anexo e, se precisar, fale com o síndico.';

type Source = {
  table: string;
  area: DriveArea;
  key: string[];
  label: string;
  // Mês (YYYY-MM-DD) da subpasta no Drive; null = raiz da pasta do condomínio.
  monthSql: string | null;
  mimeSql: string;
  nameColumn: string;
  driveColumn: string;
  // Tabela que nunca guardou arquivo no banco: sem coluna content.
  hasContent: boolean;
};

const SOURCES: Source[] = [
  { table: 'accountability_expense_attachments', area: 'prestacaoContas', key: ['expense_id', 'kind'], label: 'anexo de despesa', monthSql: `to_char(t.reference_month, 'YYYY-MM-DD')`, mimeSql: 't.mime_type', nameColumn: 'file_name', driveColumn: 'drive_file_id', hasContent: true },
  { table: 'accountability_report_statements', area: 'prestacaoContas', key: ['report_id'], label: 'extrato', monthSql: `to_char(t.reference_month, 'YYYY-MM-DD')`, mimeSql: 't.mime_type', nameColumn: 'file_name', driveColumn: 'drive_file_id', hasContent: true },
  // Mesmo lugar onde o envio pela tela grava (subpasta do mês da ocorrência).
  { table: 'occurrence_attachments', area: 'ocorrencias', key: ['id'], label: 'anexo de ocorrência', monthSql: `(select to_char(o.created_at, 'YYYY-MM-DD') from occurrences o where o.id = t.occurrence_id)`, mimeSql: 't.mime_type', nameColumn: 'file_name', driveColumn: 'drive_file_id', hasContent: true },
  // Regimento: pasta da área, sem mês, sempre PDF (a tabela não guarda o tipo).
  { table: 'regulation_documents', area: 'regimento', key: ['condominium_id'], label: 'regimento interno', monthSql: null, mimeSql: `'application/pdf'`, nameColumn: 'file_name', driveColumn: 'drive_file_id', hasContent: true },
  { table: 'debt_agreement_payment_corrections', area: 'acordos', key: ['id'], label: 'comprovante de correção de acordo', monthSql: `to_char(t.created_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')`, mimeSql: `coalesce(t.receipt_mime_type, 'application/octet-stream')`, nameColumn: 'receipt_file_name', driveColumn: 'receipt_drive_file_id', hasContent: false },
];

const pendingWhere = (source: Source) => source.hasContent
  ? `((t.content is not null and t.${source.driveColumn} is null) or (t.${source.driveColumn} is not null and not t.drive_condo_owned))`
  : `(t.${source.driveColumn} is not null and not t.drive_condo_owned)`;

export type DriveMigrationResult = { moved: number; failed: number; skipped?: string };

// Quantos arquivos do condomínio ainda não estão no Drive do condomínio
// (no banco ou na conta da plataforma).
export const countFilesInDatabase = async (condominiumId: string) => {
  const parts = SOURCES.map(source => `(select count(*) from ${source.table} t where t.condominium_id=$1 and ${pendingWhere(source)})`);
  const result = await query<{ count: number }>(`select ${parts.join(' + ')} as count`, [condominiumId]);
  return Number(result.rows[0]?.count || 0);
};
export const countPendingFiles = countFilesInDatabase;

const running = new Set<string>();

export const migrateCondominiumFilesToDrive = async (condominiumId: string): Promise<DriveMigrationResult> => {
  // Duas rodadas ao mesmo tempo (conectar + job diário) enviariam o mesmo
  // arquivo duas vezes.
  if (running.has(condominiumId)) return { moved: 0, failed: 0, skipped: 'Migração já em andamento.' };
  running.add(condominiumId);
  try {
    try { await getCondoDrive(condominiumId); }
    catch (error) { return { moved: 0, failed: 0, skipped: error instanceof Error ? error.message : DRIVE_NOT_CONNECTED_MESSAGE }; }

    const result: DriveMigrationResult = { moved: 0, failed: 0 };
    for (const source of SOURCES) {
      const keyList = source.key.map(column => `t.${column}`).join(', ');
      const pending = await query<Record<string, string | null>>(
        `select ${keyList}, ${source.monthSql ?? 'null'} reference_month, t.${source.nameColumn} file_name, ${source.mimeSql} mime_type, t.${source.driveColumn} old_drive_id
         from ${source.table} t where t.condominium_id=$1 and ${pendingWhere(source)}`,
        [condominiumId],
      );
      for (const row of pending.rows) {
        const where = source.key.map((column, index) => `${column}=$${index + 1}`).join(' and ');
        const keyValues = source.key.map(column => row[column]);
        const oldDriveId = row.old_drive_id;
        let newDriveId: string | null = null;
        try {
          let content: Buffer | null = null;
          if (oldDriveId) {
            if (!isPlatformDriveConfigured()) throw new Error('conta antiga da plataforma não configurada para ler o arquivo');
            content = await downloadPlatformFile(oldDriveId);
          } else {
            const file = await query<{ content: Buffer }>(`select content from ${source.table} where ${where}`, keyValues);
            content = file.rows[0]?.content || null;
          }
          if (!content) continue;
          newDriveId = await uploadCondoFile(condominiumId, {
            area: source.area,
            referenceMonth: row.reference_month,
            fileName: String(row.file_name || 'arquivo'),
            mimeType: String(row.mime_type || 'application/octet-stream'),
            buffer: content,
          });
          const size = await getCondoFileSize(condominiumId, newDriveId);
          if (size !== content.length) throw new Error(`tamanho no Drive do condomínio (${size}) diferente do original (${content.length})`);
          // Só grava se o registro ainda aponta para a mesma origem (ninguém
          // trocou o arquivo pela tela no meio do caminho).
          const sameOrigin = oldDriveId
            ? `${source.driveColumn}=$${keyValues.length + 2}`
            : `${source.driveColumn} is null and content is not null`;
          const clearContent = source.hasContent ? ', content=null' : '';
          const updated = await query(
            `update ${source.table} set ${source.driveColumn}=$${keyValues.length + 1}, drive_condo_owned=true${clearContent} where ${where} and ${sameOrigin}`,
            oldDriveId ? [...keyValues, newDriveId, oldDriveId] : [...keyValues, newDriveId],
          );
          if (!updated.rowCount) {
            await deleteNew(condominiumId, newDriveId);
            continue;
          }
          if (oldDriveId) await deletePlatformFile(oldDriveId);
          result.moved += 1;
        } catch (error) {
          result.failed += 1;
          if (newDriveId) await deleteNew(condominiumId, newDriveId);
          console.warn(`Migração para o Drive do condomínio: falha ao mover ${source.label}`, { condominiumId, key: keyValues, error: error instanceof Error ? error.message : error });
        }
      }
    }
    if (result.moved || result.failed) console.log(`Migração para o Drive do condomínio (${condominiumId}): ${result.moved} arquivo(s) movido(s), ${result.failed} com falha.`);
    return result;
  } finally {
    running.delete(condominiumId);
  }
};

const deleteNew = async (condominiumId: string, fileId: string) => {
  try { const condo = await getCondoDrive(condominiumId); await condo.drive.files.delete({ fileId }); } catch { /* melhor esforço */ }
};

// Job diário: todos os condomínios conectados com arquivo ainda fora do Drive deles.
export const migrateAllCondominiumFilesToDrive = async () => {
  const pending = SOURCES.map(source => `exists(select 1 from ${source.table} t where t.condominium_id=c.id and ${pendingWhere(source)})`).join(' or ');
  const condos = await query<{ id: string }>(`select c.id from condominiums c where c.drive_refresh_token_enc is not null and (${pending})`);
  for (const condo of condos.rows) {
    try {
      await migrateCondominiumFilesToDrive(condo.id);
    } catch (error) {
      console.warn('Migração para o Drive do condomínio falhou', { condominiumId: condo.id, error: error instanceof Error ? error.message : error });
    }
  }
};
