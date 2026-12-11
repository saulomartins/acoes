import { describe, expect, it } from 'vitest';
import { isBusinessDay, latestChargeableDueDate, nextBusinessDay, todayInSaoPaulo } from './businessDays';

describe('businessDays', () => {
  it('fim de semana e feriados nacionais (fixos e móveis) não são dias úteis', () => {
    expect(isBusinessDay('2026-12-11')).toBe(true); // sexta
    expect(isBusinessDay('2026-12-12')).toBe(false); // sábado
    expect(isBusinessDay('2026-12-25')).toBe(false); // Natal
    expect(isBusinessDay('2026-11-20')).toBe(false); // Consciência Negra
    expect(isBusinessDay('2027-02-08')).toBe(false); // Carnaval (segunda)
    expect(isBusinessDay('2027-02-09')).toBe(false); // Carnaval (terça)
    expect(isBusinessDay('2027-03-26')).toBe(false); // Sexta-feira Santa
    expect(isBusinessDay('2027-05-27')).toBe(false); // Corpus Christi
  });

  it('próximo dia útil pula fim de semana e feriado', () => {
    expect(nextBusinessDay('2026-12-10')).toBe('2026-12-11');
    expect(nextBusinessDay('2026-12-11')).toBe('2026-12-14');
    expect(nextBusinessDay('2026-12-24')).toBe('2026-12-28');
  });

  it('aviso de vencido só depois do dia útil de compensação', () => {
    // vence qui 10/12, compensa sex 11/12: na sexta ainda não cobra, no sábado sim
    expect(latestChargeableDueDate('2026-12-11') < '2026-12-10').toBe(true);
    expect(latestChargeableDueDate('2026-12-12')).toBe('2026-12-10');
    // vence sex 11/12, compensa seg 14/12: cobra a partir de ter 15/12
    expect(latestChargeableDueDate('2026-12-14') < '2026-12-11').toBe(true);
    expect(latestChargeableDueDate('2026-12-15')).toBe('2026-12-11');
    // vence sáb 12/12: paga seg 14/12 sem atraso, compensa ter 15/12 -> cobra a partir de qua 16/12
    expect(latestChargeableDueDate('2026-12-15') < '2026-12-12').toBe(true);
    expect(latestChargeableDueDate('2026-12-16')).toBe('2026-12-14');
    // véspera de Natal (qui 24/12) compensa seg 28/12 -> cobra a partir de ter 29/12
    expect(latestChargeableDueDate('2026-12-28') < '2026-12-24').toBe(true);
    expect(latestChargeableDueDate('2026-12-29') >= '2026-12-24').toBe(true);
  });

  it('data de hoje no fuso de São Paulo', () => {
    expect(todayInSaoPaulo(new Date('2026-12-11T02:00:00Z'))).toBe('2026-12-10');
    expect(todayInSaoPaulo(new Date('2026-12-11T12:00:00Z'))).toBe('2026-12-11');
  });
});
