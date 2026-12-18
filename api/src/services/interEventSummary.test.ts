import { describe, expect, it } from 'vitest';
import { summarizeInterEvent } from './interService';

describe('summarizeInterEvent — invoice_events guarda só o resumo', () => {
  it('consulta ao Inter: tira pagador e Pix, mantém situação, valores e identificadores', () => {
    const summary = summarizeInterEvent({
      cobranca: { codigoSolicitacao: 'abc', seuNumero: '04-2026', situacao: 'RECEBIDO', dataSituacao: '2026-04-10', dataVencimento: '2026-04-10', valorNominal: '271.57', valorTotalRecebido: '271.57', origemRecebimento: 'PIX', pagador: { cpfCnpj: '12345678900', nome: 'Fulano' } },
      boleto: { nossoNumero: '906', linhaDigitavel: '0000' },
      pix: { pixCopiaECola: 'longo...' },
    });
    expect(summary).toEqual({ codigoSolicitacao: 'abc', seuNumero: '04-2026', situacao: 'RECEBIDO', dataSituacao: '2026-04-10', dataVencimento: '2026-04-10', valorNominal: '271.57', valorTotalRecebido: '271.57', origemRecebimento: 'PIX', nossoNumero: '906', resumido: true });
    expect(JSON.stringify(summary)).not.toContain('12345678900');
  });
  it('webhook: usa os campos de nível de cima', () => {
    expect(summarizeInterEvent({ codigoSolicitacao: 'x', situacao: 'RECEBIDO', dataHoraSituacao: '2026-12-18T10:00:00', valorTotalRecebido: '3.00', pixCopiaECola: 'longo' }))
      .toEqual({ codigoSolicitacao: 'x', situacao: 'RECEBIDO', dataSituacao: '2026-12-18T10:00:00', valorTotalRecebido: '3.00', resumido: true });
  });
});
