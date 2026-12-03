// Extrai o texto de um PDF com o pdf-parse, contornando a instabilidade dele.
//
// O pdf-parse 1.x embute um pdf.js antigo (v1.10) que, no Node atual, falha de
// forma ALEATÓRIA com "bad XRef entry" — o mesmo arquivo lido 20 vezes falhou
// de 1 a 4 vezes (medido em 03/12/2026, PDFs gerados pelo pdfkit). Como cada
// leitura leva milissegundos, tentar de novo é barato. Se ainda assim falhar,
// relê com o "startxref" zerado, o que força o pdf.js a reindexar os objetos
// do arquivo (modo de recuperação) em vez de confiar na tabela xref.
//
// O index do pdf-parse roda um "modo de depuração" (abre um PDF de exemplo que
// não existe) quando é carregado fora do CommonJS clássico; o módulo interno
// não tem esse efeito colateral.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse: (buffer: Buffer) => Promise<{ text: string }> = require('pdf-parse/lib/pdf-parse.js');

const ATTEMPTS = 4;

const withoutXref = (buffer: Buffer) => {
  const raw = buffer.toString('latin1');
  const index = raw.lastIndexOf('startxref');
  return index < 0 ? null : Buffer.from(`${raw.slice(0, index)}startxref\n0\n%%EOF\n`, 'latin1');
};

export const readPdfText = async (buffer: Buffer): Promise<string> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try { return (await pdfParse(buffer)).text || ''; }
    catch (error) { lastError = error; }
  }
  const repaired = withoutXref(buffer);
  if (repaired) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return (await pdfParse(repaired)).text || ''; }
      catch (error) { lastError = error; }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Não foi possível ler o PDF.');
};
