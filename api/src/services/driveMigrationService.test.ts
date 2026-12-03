import { beforeEach, describe, expect, it, vi } from 'vitest';

// Banco falso com só as consultas da migração. Anexos de despesa e regimento
// têm estado; as demais tabelas não têm nada pendente.
type Row = { content: Buffer | null; drive_file_id: string | null; drive_condo_owned: boolean };
const db = vi.hoisted(() => ({
  attachments: [] as Array<Row & { expense_id: string; kind: string; reference_month: string; file_name: string; mime_type: string }>,
  regulation: null as null | (Row & { file_name: string }),
}));

const pending = (row: Row) => Boolean(row.content && !row.drive_file_id);

vi.mock('../db', () => ({
  query: vi.fn(async (sql: string, params: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (/from (accountability_report_statements|occurrence_attachments) t where/.test(s)) return { rows: [], rowCount: 0 };
    if (s.startsWith('select t.expense_id, t.kind,')) {
      return { rows: db.attachments.filter(pending).map(a => ({ expense_id: a.expense_id, kind: a.kind, reference_month: a.reference_month, file_name: a.file_name, mime_type: a.mime_type })) };
    }
    if (s.startsWith('select t.condominium_id, null reference_month')) {
      return { rows: db.regulation && pending(db.regulation) ? [{ condominium_id: 'condo-1', reference_month: null, file_name: db.regulation.file_name, mime_type: 'application/pdf' }] : [] };
    }
    const find = () => db.attachments.find(a => a.expense_id === params[0] && a.kind === params[1]);
    if (s.startsWith('select content from accountability_expense_attachments')) return { rows: find() ? [{ content: find()!.content }] : [] };
    if (s.startsWith('select content from regulation_documents')) return { rows: db.regulation ? [{ content: db.regulation.content }] : [] };
    if (s.startsWith('update accountability_expense_attachments set drive_file_id')) {
      const row = find();
      if (!row || row.drive_file_id || !row.content) return { rowCount: 0 };
      row.drive_file_id = params[2]; row.content = null; row.drive_condo_owned = true;
      return { rowCount: 1 };
    }
    if (s.startsWith('update regulation_documents set drive_file_id')) {
      if (!db.regulation || db.regulation.drive_file_id) return { rowCount: 0 };
      db.regulation.drive_file_id = params[1]; db.regulation.content = null; db.regulation.drive_condo_owned = true;
      return { rowCount: 1 };
    }
    throw new Error(`SQL não esperado: ${s}`);
  }),
}));

// Drive falso da conta do condomínio.
const drive = vi.hoisted(() => ({
  connected: true,
  condo: new Map<string, { size: number; area: string; month: string | null }>(),
  next: 0, failUpload: false, wrongSize: false,
}));
vi.mock('./googleDriveService', () => ({
  DRIVE_NOT_CONNECTED_MESSAGE: 'não conectado',
  getCondoDrive: vi.fn(async () => {
    if (!drive.connected) throw new Error('não conectado');
    return { drive: { files: { delete: async ({ fileId }: { fileId: string }) => { drive.condo.delete(fileId); } } } };
  }),
  uploadCondoFile: vi.fn(async (_condo: string, file: { area: string; referenceMonth: string | null; buffer: Buffer }) => {
    if (drive.failUpload) throw new Error('Drive fora');
    const id = `condo-${++drive.next}`;
    drive.condo.set(id, { size: drive.wrongSize ? file.buffer.length - 1 : file.buffer.length, area: file.area, month: file.referenceMonth });
    return id;
  }),
  getCondoFileSize: vi.fn(async (_condo: string, id: string) => drive.condo.get(id)?.size ?? null),
}));

import { migrateCondominiumFilesToDrive } from './driveMigrationService';

const addDbAttachment = (expenseId: string, bytes = 1000) => db.attachments.push({
  expense_id: expenseId, kind: 'receipt', reference_month: '2026-09-01', file_name: `${expenseId}.pdf`, mime_type: 'application/pdf',
  content: Buffer.alloc(bytes, 1), drive_file_id: null, drive_condo_owned: false,
});

beforeEach(() => {
  db.attachments = [];
  db.regulation = null;
  drive.connected = true; drive.condo.clear(); drive.next = 0; drive.failUpload = false; drive.wrongSize = false;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('migrateCondominiumFilesToDrive', () => {
  it('move arquivos do banco para o Drive do condomínio e só então apaga a cópia do banco', async () => {
    addDbAttachment('d1'); addDbAttachment('d2', 5000);
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 2, failed: 0 });
    expect(db.attachments.every(a => a.content === null && a.drive_file_id && a.drive_condo_owned)).toBe(true);
    expect(drive.condo.get('condo-1')).toMatchObject({ area: 'prestacaoContas', month: '2026-09-01' });
  });

  it('falha no envio: o arquivo continua inteiro no banco', async () => {
    addDbAttachment('d1');
    drive.failUpload = true;
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 1 });
    expect(db.attachments[0].content?.length).toBe(1000);
    expect(db.attachments[0].drive_file_id).toBeNull();
  });

  it('Drive gravou tamanho diferente: não apaga do banco e remove a cópia ruim', async () => {
    addDbAttachment('d1');
    drive.wrongSize = true;
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 1 });
    expect(db.attachments[0].content?.length).toBe(1000);
    expect(drive.condo.size).toBe(0);
  });

  it('condomínio sem Drive conectado: não mexe em nada', async () => {
    addDbAttachment('d1');
    drive.connected = false;
    const result = await migrateCondominiumFilesToDrive('condo-1');
    expect(result.moved).toBe(0);
    expect(result.skipped).toBeTruthy();
    expect(db.attachments[0].content?.length).toBe(1000);
  });

  it('regimento em PDF vai para a pasta "Regimento interno", sem mês', async () => {
    db.regulation = { content: Buffer.alloc(300, 2), drive_file_id: null, drive_condo_owned: false, file_name: 'regimento.pdf' };
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 1, failed: 0 });
    expect(db.regulation.content).toBeNull();
    expect(drive.condo.get(db.regulation.drive_file_id!)).toMatchObject({ area: 'regimento', month: null });
  });

  it('rodar de novo não envia o mesmo arquivo duas vezes', async () => {
    addDbAttachment('d1');
    await migrateCondominiumFilesToDrive('condo-1');
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 0 });
    expect(drive.condo.size).toBe(1);
  });
});
