// Dias úteis bancários (compensação de boleto). Fim de semana e feriados
// nacionais, incluindo os móveis em que os bancos não abrem (Carnaval,
// Sexta-feira Santa, Corpus Christi). Feriados municipais/estaduais ficam de
// fora: nesses dias a compensação nacional segue normalmente.
// Datas sempre como 'AAAA-MM-DD' (dia civil, sem fuso).

const pad = (n: number) => String(n).padStart(2, '0');
const toIso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromIso = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const addDays = (iso: string, days: number) => {
  const d = fromIso(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
};

// Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano).
const easter = (year: number) => {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
};

const holidayCache = new Map<number, Set<string>>();
const holidays = (year: number) => {
  let set = holidayCache.get(year);
  if (!set) {
    const e = easter(year);
    set = new Set([
      ...['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map(md => `${year}-${md}`),
      addDays(e, -48), addDays(e, -47), // Carnaval (segunda e terça)
      addDays(e, -2), // Sexta-feira Santa
      addDays(e, 60), // Corpus Christi
    ]);
    holidayCache.set(year, set);
  }
  return set;
};

export const isBusinessDay = (iso: string) => {
  const weekday = fromIso(iso).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidays(Number(iso.slice(0, 4))).has(iso);
};

export const nextBusinessDay = (iso: string) => {
  let d = addDays(iso, 1);
  while (!isBusinessDay(d)) d = addDays(d, 1);
  return d;
};

// Hoje no fuso de São Paulo (o servidor roda em UTC).
export const todayInSaoPaulo = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// Último vencimento que já pode ser cobrado como atrasado hoje: o pagamento
// feito no próprio dia do vencimento só compensa no dia útil seguinte, então
// o boleto só é dado como vencido depois que esse dia útil terminou.
// Vencimento em dia não útil é pago sem atraso no dia útil seguinte, então a
// compensação conta a partir dali.
// Ex.: vence qui 10/12 -> compensa sex 11/12 -> cobrável a partir de sáb 12/12.
//      vence sex 11/12 -> compensa seg 14/12 -> cobrável a partir de ter 15/12.
//      vence sáb 12/12 -> paga até seg 14/12, compensa ter 15/12 -> a partir de qua 16/12.
export const compensationDate = (due: string) => nextBusinessDay(isBusinessDay(due) ? due : nextBusinessDay(due));
export const latestChargeableDueDate = (today: string) => {
  let due = addDays(today, -1);
  while (compensationDate(due) >= today) due = addDays(due, -1);
  return due;
};
