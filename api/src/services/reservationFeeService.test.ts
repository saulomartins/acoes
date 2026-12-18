import { describe, expect, it } from 'vitest';
import { feeBoletoDescription, feeCancelDate, feeDueDate, feeLeadTimeError, parseSpaceFee, reservationLocalDate } from './reservationFeeService';

// 20/01/2027 19:00 em São Paulo (UTC-3) = 22:00Z.
const evening = new Date('2027-01-20T22:00:00Z');
// 20/01/2027 00:00 em São Paulo = 03:00Z (reserva de dia inteiro).
const midnight = new Date('2027-01-20T03:00:00Z');

describe('datas da taxa de reserva', () => {
  it('usa o dia civil de São Paulo, não o UTC', () => {
    expect(reservationLocalDate(new Date('2027-01-21T01:30:00Z'))).toBe('2027-01-20');
    expect(reservationLocalDate(midnight)).toBe('2027-01-20');
  });

  it('vence sempre 10 dias antes da reserva', () => {
    expect(feeDueDate(evening)).toBe('2027-01-10');
    expect(feeDueDate(midnight)).toBe('2027-01-10');
  });

  it('cancela N dias antes da reserva', () => {
    expect(feeCancelDate(evening, 3)).toBe('2027-01-17');
    expect(feeCancelDate(evening, 8)).toBe('2027-01-12');
  });
});

describe('antecedência mínima', () => {
  it('espaço sem taxa nunca bloqueia', () => {
    expect(feeLeadTimeError(null, evening, '2027-01-19')).toBeNull();
  });
  it('aceita até o dia em que o boleto vence', () => {
    expect(feeLeadTimeError(15000, evening, '2027-01-09')).toBeNull();
    expect(feeLeadTimeError(15000, evening, '2027-01-10')).toBeNull();
  });
  it('bloqueia com menos de 10 dias, explicando o prazo', () => {
    expect(feeLeadTimeError(15000, evening, '2027-01-11')).toMatch(/10 dias de antecedência/);
  });
});

describe('texto do boleto', () => {
  it('junta a descrição do síndico com a data e respeita 78 caracteres', () => {
    expect(feeBoletoDescription('Taxa de limpeza do salão', evening)).toBe('Taxa de limpeza do salão - reserva 20/01/2027');
    expect(feeBoletoDescription('x'.repeat(55), evening).length).toBeLessThanOrEqual(78);
  });
});

describe('configuração da taxa do espaço', () => {
  it('valor vazio remove a taxa', () => {
    expect(parseSpaceFee({ feeCents: null })).toEqual({ feeCents: null, feeDescription: null, feeRequired: false, feeAutoCancel: false, feeCancelDaysBefore: null });
  });
  it('exige descrição curta e a escolha de obrigatoriedade', () => {
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'ab', feeRequired: true })).toHaveProperty('error');
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'x'.repeat(56), feeRequired: true })).toHaveProperty('error');
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'Limpeza' })).toHaveProperty('error');
  });
  it('cancelamento automático só com pagamento obrigatório', () => {
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'Limpeza', feeRequired: false, feeAutoCancel: true, feeCancelDaysBefore: 3 }))
      .toEqual({ feeCents: 15000, feeDescription: 'Limpeza', feeRequired: false, feeAutoCancel: false, feeCancelDaysBefore: null });
  });
  it('dias de cancelamento entre 1 e 8 (folga de compensação)', () => {
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'Limpeza', feeRequired: true, feeAutoCancel: true, feeCancelDaysBefore: 9 })).toHaveProperty('error');
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: 'Limpeza', feeRequired: true, feeAutoCancel: true, feeCancelDaysBefore: 0 })).toHaveProperty('error');
    expect(parseSpaceFee({ feeCents: 15000, feeDescription: '  Limpeza   do salão ', feeRequired: true, feeAutoCancel: true, feeCancelDaysBefore: 8 }))
      .toEqual({ feeCents: 15000, feeDescription: 'Limpeza do salão', feeRequired: true, feeAutoCancel: true, feeCancelDaysBefore: 8 });
  });
  it('valor fora da faixa', () => {
    expect(parseSpaceFee({ feeCents: 50, feeDescription: 'Limpeza', feeRequired: true })).toHaveProperty('error');
    expect(parseSpaceFee({ feeCents: 150.5, feeDescription: 'Limpeza', feeRequired: true })).toHaveProperty('error');
  });
});
