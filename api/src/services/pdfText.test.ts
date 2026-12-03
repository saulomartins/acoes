import { describe, expect, it } from 'vitest';
import PDFDocument from 'pdfkit';
import { readPdfText } from './pdfText';

const makePdf = (lines: string[]) => new Promise<Buffer>(resolve => {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks: Buffer[] = [];
  doc.on('data', chunk => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  lines.forEach(line => doc.text(line));
  doc.end();
});

describe('readPdfText', () => {
  // O pdf.js embutido no pdf-parse falha de forma aleatória ("bad XRef
  // entry"); sem as novas tentativas, 40 leituras seguidas quase nunca passam.
  it('lê o mesmo PDF repetidas vezes sem falhar', async () => {
    const buffer = await makePdf(['Comprovante de transferência Pix', 'Valor R$ 1.250,00', 'Data 12/11/2026 09:15']);
    for (let i = 0; i < 40; i++) {
      expect(await readPdfText(buffer)).toContain('Valor R$ 1.250,00');
    }
  });

  it('arquivo que não é PDF: erro, sem travar', async () => {
    await expect(readPdfText(Buffer.from('isto não é um pdf'))).rejects.toBeTruthy();
  });
});
