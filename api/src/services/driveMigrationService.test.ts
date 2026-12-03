import { beforeEach, describe, expect, it, vi } from 'vitest';

// Banco falso com só as consultas da migração. Anexos de despesa e regimento
// têm estado; as demais tabelas não têm nada pendente.
type Row = { content: Buffer | null; drive_file_id: string | null; drive_condo_owned: boolean };
const db = vi.hoisted(() => ({
  attachments: [] as Array<Row & { expense_id: string; kind: string; reference_month: string; file_name: string; mime_type: string }>,
  regulation: null as null | (Row & { file_name: string }),
}));

const pending = (row: Row) => (row.content && !row.drive_file_id) || (row.drive_file_id && !row.drive_condo_owned);

vi.mock('../db', () => ({
  query: vi.fn(async (sql: string, params: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (/from (accountability_report_statements|occurrence_attachments|debt_agreement_payment_corrections) t where/.test(s)) return { rows: [], rowCount: 0 };
    if (s.startsWith('select t.expense_id, t.kind,')) {
      return { rows: db.attachments.filter(pending).map(a => ({ expense_id: a.expense_id, kind: a.kind, reference_month: a.reference_month, file_name: a.file_name, mime_type: a.mime_type, old_drive_id: a.drive_file_id })) };
    }
    if (s.startsWith('select t.condominium_id, null reference_month')) {
      return { rows: db.regulation && pending(db.regulation) ? [{ condominium_id: 'condo-1', reference_month: null, file_name: db.regulation.file_name, mime_type: 'application/pdf', old_drive_id: db.regulation.drive_file_id }] : [] };
    }
    const find = () => db.attachments.find(a => a.expense_id === params[0] && a.kind === params[1]);
    if (s.startsWith('select content from accountability_expense_attachments')) return { rows: find() ? [{ content: find()!.content }] : [] };
    if (s.startsWith('select content from regulation_documents')) return { rows: db.regulation ? [{ content: db.regulation.content }] : [] };
    if (s.startsWith('update accountability_expense_attachments set drive_file_id')) {
      const row = find();
      const fromPlatform = s.includes('drive_file_id=$4');
      if (!row || (fromPlatform ? row.drive_file_id !== params[3] : (row.drive_file_id || !row.content))) return { rowCount: 0 };
      row.drive_file_id = params[2]; row.content = null; row.drive_condo_owned = true;
      return { rowCount: 1 };
    }
    if (s.startsWith('update regulation_documents set drive_file_id')) {
      if (!db.regulation) return { rowCount: 0 };
      db.regulation.drive_file_id = params[1]; db.regulation.content = null; db.regulation.drive_condo_owned = true;
      return { rowCount: 1 };
    }
    throw new Error(`SQL não esperado: ${s}`);
  }),
}));

// Drive falso: arquivos da conta do condomínio e da conta antiga da plataforma.
const drive = vi.hoisted(() => ({
  connected: true,
  condo: new Map<string, { size: number; area: string; month: string | null }>(),
  platform: new Map<string, Buffer>(),
  next: 0, failUpload: false, wrongSize: false,
}));
vi.mock('./googleDriveService', () => ({
  DRIVE_NOT_CONNECTED_MESSAGE: 'não conectado',
  isPlatformDriveConfigured: () => true,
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
  downloadPlatformFile: vi.fn(async (id: string) => { const file = drive.platform.get(id); if (!file) throw new Error('não encontrado'); return file; }),
  deletePlatformFile: vi.fn(async (id: string) => { drive.platform.delete(id); }),
}));

import { migrateCondominiumFilesToDrive } from './driveMigrationService';

const addDbAttachment = (expenseId: string, bytes = 1000) => db.attachments.push({
  expense_id: expenseId, kind: 'receipt', reference_month: '2026-09-01', file_name: `${expenseId}.pdf`, mime_type: 'application/pdf',
  content: Buffer.alloc(bytes, 1), drive_file_id: null, drive_condo_owned: false,
});
const addPlatformAttachment = (expenseId: string, bytes = 800) => {
  const id = `plat-${expenseId}`;
  drive.platform.set(id, Buffer.alloc(bytes, 3));
  db.attachments.push({ expense_id: expenseId, kind: 'proof', reference_month: '2026-10-01', file_name: `${expenseId}.pdf`, mime_type: 'application/pdf', content: null, drive_file_id: id, drive_condo_owned: false });
};

beforeEach(() => {
  db.attachments = [];
  db.regulation = null;
  drive.connected = true; drive.condo.clear(); drive.platform.clear(); drive.next = 0; drive.failUpload = false; drive.wrongSize = false;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('migrateCondominiumFilesToDrive', () => {
  it('move arquivos do banco para o Drive do condomínio e só então apaga a cópia do banco', async () => {
    addDbAttachment('d1'); addDbAttachment('d2', 5000);
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 2, failed: 0 });
    expect(db.attachments.every(a => a.content === null && a.drive_file_id && a.drive_condo_owned)).toBe(true);
    expect(drive.condo.size).toBe(2);
  });

  it('copia arquivo antigo da conta da plataforma para o condomínio e apaga da plataforma', async () => {
    addPlatformAttachment('p1');
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 1, failed: 0 });
    expect(db.attachments[0].drive_file_id).toBe('condo-1');
    expect(db.attachments[0].drive_condo_owned).toBe(true);
    expect(drive.platform.size).toBe(0);
    expect(drive.condo.get('condo-1')).toMatchObject({ area: 'prestacaoContas', month: '2026-10-01' });
  });

  it('falha no envio: o arquivo continua onde estava (banco e plataforma)', async () => {
    addDbAttachment('d1'); addPlatformAttachment('p1');
    drive.failUpload = true;
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 2 });
    expect(db.attachments[0].content?.length).toBe(1000);
    expect(db.attachments[1].drive_file_id).toBe('plat-p1');
    expect(drive.platform.size).toBe(1);
  });

  it('Drive gravou tamanho diferente: não apaga a origem e remove a cópia ruim', async () => {
    addPlatformAttachment('p1');
    drive.wrongSize = true;
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 1 });
    expect(drive.platform.size).toBe(1);
    expect(drive.condo.size).toBe(0);
    expect(db.attachments[0].drive_condo_owned).toBe(false);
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
    addDbAttachment('d1'); addPlatformAttachment('p1');
    await migrateCondominiumFilesToDrive('condo-1');
    await expect(migrateCondominiumFilesToDrive('condo-1')).resolves.toEqual({ moved: 0, failed: 0 });
    expect(drive.condo.size).toBe(2);
  });
});
