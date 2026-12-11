import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildGuestTemplate, guestRuleError, parseGuestText, parseGuestWorkbook, validateGuests } from './reservationGuests';

describe('validateGuests', () => {
  it('limpa espaços, aceita documento opcional e lista vazia', () => {
    expect(validateGuests(undefined)).toEqual({ guests: [] });
    expect(validateGuests([{ name: '  Ana   Souza ', document: ' 12.345.678-9 ' }, { name: 'Bruno' }])).toEqual({
      guests: [{ name: 'Ana Souza', document: '12.345.678-9' }, { name: 'Bruno', document: null }],
    });
  });

  it('recusa nome repetido (sem diferenciar acento ou maiúscula) e nome curto', () => {
    expect(validateGuests([{ name: 'José Lima' }, { name: 'jose lima' }])).toEqual({ error: '"jose lima" aparece mais de uma vez na lista de convidados.' });
    expect(validateGuests([{ name: 'A' }])).toHaveProperty('error');
    expect(validateGuests('Ana')).toHaveProperty('error');
  });
});

describe('guestRuleError', () => {
  it('trava convidados quando o espaço é só para moradores', () => {
    expect(guestRuleError({ capacity: 20, allows_external_guests: false }, 1)).toMatch(/não permite convidados/);
    expect(guestRuleError({ capacity: 20, allows_external_guests: false }, 0)).toBeNull();
  });

  it('conta o solicitante na capacidade', () => {
    expect(guestRuleError({ capacity: 10, allows_external_guests: true }, 9)).toBeNull();
    expect(guestRuleError({ capacity: 10, allows_external_guests: true }, 10)).toMatch(/soma 11\. Remova 1 convidado/);
    expect(guestRuleError({ capacity: null, allows_external_guests: true }, 300)).toBeNull();
  });
});

describe('parseGuestText', () => {
  it('lê colunas coladas do Excel com cabeçalho', () => {
    expect(parseGuestText('Nome\tDocumento\nAna Souza\t123\nBruno Reis\t\n\n')).toEqual({
      guests: [{ name: 'Ana Souza', document: '123' }, { name: 'Bruno Reis', document: null }],
      issues: [],
    });
  });

  it('lê CSV com ponto e vírgula e aspas, sem cabeçalho, e aponta repetidos', () => {
    const result = parseGuestText('"Souza; Ana";111\nCarla Dias;222\ncarla dias;333');
    expect(result.guests).toEqual([{ name: 'Souza; Ana', document: '111' }, { name: 'Carla Dias', document: '222' }]);
    expect(result.issues).toEqual(['Linha 3: "carla dias" repetido.']);
  });

  it('um nome por linha', () => {
    expect(parseGuestText('Ana\nBruno').guests.map(g => g.name)).toEqual(['Ana', 'Bruno']);
  });
});

describe('planilha-modelo', () => {
  it('o modelo preenchido volta como lista de convidados', async () => {
    const template = await buildGuestTemplate();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(template as any);
    const sheet = workbook.getWorksheet('Convidados')!;
    sheet.addRow(['Ana Souza', '12.345.678-9']);
    sheet.addRow(['Bruno Reis']);
    const filled = Buffer.from(await workbook.xlsx.writeBuffer());
    expect(await parseGuestWorkbook(filled)).toEqual({
      guests: [{ name: 'Ana Souza', document: '12.345.678-9' }, { name: 'Bruno Reis', document: null }],
      issues: [],
    });
  });
});
