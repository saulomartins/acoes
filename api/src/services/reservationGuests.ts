import ExcelJS from 'exceljs';

// Lista de convidados da reserva de espaço: validação do que o morador envia
// e leitura da planilha-modelo (.xlsx) ou de um .csv exportado do Excel.

export type ReservationGuest = { name: string; document: string | null };

export const MAX_GUESTS = 500;

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const key = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Valida e normaliza a lista enviada pelo app. Devolve a lista limpa ou a
// primeira mensagem de erro para mostrar ao morador.
export const validateGuests = (input: unknown): { guests: ReservationGuest[] } | { error: string } => {
  if (input === undefined || input === null) return { guests: [] };
  if (!Array.isArray(input)) return { error: 'Lista de convidados inválida.' };
  if (input.length > MAX_GUESTS) return { error: `A lista pode ter no máximo ${MAX_GUESTS} convidados.` };
  const guests: ReservationGuest[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of input.entries()) {
    const name = clean(typeof raw === 'string' ? raw : (raw as any)?.name);
    const document = clean(typeof raw === 'string' ? '' : (raw as any)?.document);
    if (name.length < 2 || name.length > 120) return { error: `Convidado ${index + 1}: informe o nome (2 a 120 caracteres).` };
    if (document.length > 30) return { error: `Convidado ${name}: o documento deve ter no máximo 30 caracteres.` };
    if (seen.has(key(name))) return { error: `"${name}" aparece mais de uma vez na lista de convidados.` };
    seen.add(key(name));
    guests.push({ name, document: document || null });
  }
  return { guests };
};

// Verifica o limite do espaço: o solicitante conta como uma pessoa.
export const guestRuleError = (space: { capacity: number | null; allows_external_guests: boolean }, guestCount: number) => {
  if (guestCount > 0 && !space.allows_external_guests) return 'Este espaço não permite convidados de fora do condomínio. Remova a lista de convidados.';
  if (space.capacity && guestCount + 1 > space.capacity) {
    return `A capacidade deste espaço é de ${space.capacity} pessoa(s). Com você, a lista soma ${guestCount + 1}. Remova ${guestCount + 1 - space.capacity} convidado(s).`;
  }
  return null;
};

const HEADER_NAME = /^(nome|nome completo|convidado|nome do convidado)$/;
const HEADER_DOC = /^(documento|documento \(opcional\)|doc|rg|cpf|rg ou cpf|cpf ou rg)$/;

// Linhas já separadas em células -> convidados. Procura o cabeçalho nas 10
// primeiras linhas; sem cabeçalho, usa a 1ª coluna como nome e a 2ª como documento.
const rowsToGuests = (rows: string[][]) => {
  let start = 0; let nameCol = 0; let docCol = 1;
  for (let i = 0; i < Math.min(rows.length, 10); i += 1) {
    const headers = rows[i].map(cell => key(clean(cell)));
    const n = headers.findIndex(h => HEADER_NAME.test(h));
    if (n >= 0) { start = i + 1; nameCol = n; docCol = headers.findIndex(h => HEADER_DOC.test(h)); break; }
  }
  const guests: ReservationGuest[] = [];
  const issues: string[] = [];
  const seen = new Set<string>();
  for (let i = start; i < rows.length; i += 1) {
    const name = clean(rows[i][nameCol]);
    const document = docCol >= 0 ? clean(rows[i][docCol]) : '';
    if (!name && !document) continue;
    const line = i + 1;
    if (name.length < 2 || name.length > 120) { issues.push(`Linha ${line}: nome inválido.`); continue; }
    if (seen.has(key(name))) { issues.push(`Linha ${line}: "${name}" repetido.`); continue; }
    if (guests.length >= MAX_GUESTS) { issues.push(`Somente os primeiros ${MAX_GUESTS} convidados foram lidos.`); break; }
    seen.add(key(name));
    guests.push({ name, document: document.slice(0, 30) || null });
  }
  return { guests, issues };
};

const splitCsvLine = (line: string, separator: string) => {
  const cells: string[] = []; let current = ''; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') { if (quoted && line[i + 1] === '"') { current += '"'; i += 1; } else quoted = !quoted; }
    else if (char === separator && !quoted) { cells.push(current); current = ''; }
    else current += char;
  }
  cells.push(current);
  return cells;
};

// Texto colado (uma pessoa por linha; "Nome; documento", "Nome, documento"
// ou colunas copiadas do Excel, separadas por tabulação) ou conteúdo de .csv.
export const parseGuestText = (text: string) => {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(line => line.trim());
  const separator = lines.some(line => line.includes('\t')) ? '\t' : lines.some(line => line.includes(';')) ? ';' : ',';
  return rowsToGuests(lines.map(line => splitCsvLine(line, separator)));
};

export const parseGuestWorkbook = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheet = workbook.worksheets.find(item => key(item.name) === 'convidados') || workbook.worksheets[0];
  if (!sheet) return { guests: [], issues: ['A planilha não possui abas.'] };
  const rows: string[][] = [];
  for (let r = 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r); const cells: string[] = [];
    for (let c = 1; c <= Math.max(row.cellCount, 2); c += 1) cells.push(row.getCell(c).text);
    rows.push(cells);
  }
  return rowsToGuests(rows);
};

export const buildGuestTemplate = async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Convidados');
  sheet.columns = [{ header: 'Nome', key: 'name', width: 42 }, { header: 'Documento (opcional)', key: 'document', width: 24 }];
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  const help = workbook.addWorksheet('Como preencher');
  help.getColumn(1).width = 100;
  [
    'Como preencher a lista de convidados',
    '',
    '1. Use a aba "Convidados": uma pessoa por linha, a partir da linha 2.',
    '2. "Nome" é obrigatório. "Documento" (RG ou CPF) é opcional, mas ajuda a portaria.',
    '3. Não repita nomes. Linhas em branco são ignoradas.',
    '4. Você (quem solicita) já conta como uma pessoa: não precisa se incluir na lista.',
    '5. Salve como .xlsx e importe na tela "Reserva de espaços" do app.',
  ].forEach((text, index) => { help.getCell(index + 1, 1).value = text; });
  help.getRow(1).font = { bold: true, size: 13 };
  return Buffer.from(await workbook.xlsx.writeBuffer());
};
