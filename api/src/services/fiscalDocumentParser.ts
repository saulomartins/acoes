// Lê o texto de uma nota fiscal em PDF (DANFE de NF-e, NFS-e municipal ou do
// padrão nacional, recibo digitado) e SUGERE fornecedor, CNPJ/CPF, data e
// valor para o comprovante da prestação de contas. Só regras de texto, sem IA
// paga (mesma linha da Lari). Tudo é sugestão: o síndico confere antes de
// salvar. Foto de recibo de papel não tem texto — aí não há o que sugerir.

export type FiscalSuggestion = {
  docType?: 'nota_fiscal' | 'recibo';
  provider?: string;
  providerDocument?: string;
  documentDate?: string; // AAAA-MM-DD
  amountCents?: number;
  description?: string;
  found: string[]; // campos encontrados, para a tela dizer o que foi lido
};

const CNPJ = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/;
const CPF = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/;
const DATE = /\b(\d{2})\/(\d{2})\/(\d{4})\b/;
const MONEY = /(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})(?!\d)/;

const normalize = (text: string) => text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\r/g, '');

const toCents = (raw: string) => Math.round(Number(raw.replace(/\./g, '').replace(',', '.')) * 100);

const validDate = (d: string, m: string, y: string) => {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) && Number(y) >= 2000;
};

// Primeiro valor monetário logo depois de algum dos rótulos (na mesma linha
// ou nas próximas, como o pdf-parse costuma quebrar as caixas da DANFE).
const amountAfter = (text: string, labels: RegExp[]) => {
  for (const label of labels) {
    const match = label.exec(text);
    if (!match) continue;
    const window = text.slice(match.index + match[0].length, match.index + match[0].length + 120);
    const money = MONEY.exec(window);
    if (money) {
      const cents = toCents(money[1]);
      if (cents > 0) return cents;
    }
  }
  return undefined;
};

const dateAfter = (text: string, labels: RegExp[]) => {
  for (const label of labels) {
    const match = label.exec(text);
    if (!match) continue;
    const date = DATE.exec(text.slice(match.index + match[0].length, match.index + match[0].length + 80));
    if (date && validDate(date[1], date[2], date[3])) return `${date[3]}-${date[2]}-${date[1]}`;
  }
  return undefined;
};

const cleanName = (value: string) => value
  .replace(/^[\s:\-–]+/, '')
  .replace(/\s*(CNPJ|CPF|Inscri[cç][aã]o|Endere[cç]o|IE\b|Telefone|Fone).*$/i, '')
  .replace(/\s{2,}/g, ' ')
  .trim()
  .slice(0, 120);

const looksLikeName = (value: string) => value.length >= 3 && /[A-Za-zÀ-ÿ]{3}/.test(value) && !CNPJ.test(value) && !DATE.test(value)
  && !/^(DANFE|DOCUMENTO|NOTA FISCAL|NF-?E|NFS-?E|IDENTIFICA|DADOS|PRESTADOR|TOMADOR|EMITENTE|DESTINAT|ENTRADA|SA[IÍ]DA|N[ºo°]|S[EÉ]RIE|FOLHA|CHAVE|PROTOCOLO|NATUREZA)/i.test(value);

const providerName = (text: string, lines: string[]) => {
  // Rótulo explícito: NFS-e municipal e padrão nacional.
  const labeled = /(?:Nome\s*\/\s*Nome Empresarial|Nome\s*\/\s*Raz[aã]o Social|Raz[aã]o Social\s*\/\s*Nome|Raz[aã]o Social|Nome Empresarial)\s*[:\-]?\s*\n?\s*([^\n]+)/i.exec(text);
  if (labeled) {
    const name = cleanName(labeled[1]);
    if (looksLikeName(name)) return name;
  }
  // DANFE: primeira linha com nome depois de "IDENTIFICAÇÃO DO EMITENTE"
  // (ou "RECEBEMOS DE <EMPRESA>" no canhoto).
  const received = /RECEBEMOS DE\s+(.+?)\s+OS PRODUTOS/i.exec(text.replace(/\n/g, ' '));
  if (received && looksLikeName(cleanName(received[1]))) return cleanName(received[1]);
  const emitterIndex = lines.findIndex(line => /IDENTIFICA[CÇ][AÃ]O DO EMITENTE|EMITENTE DA NFS-?E|PRESTADOR DE SERVI[CÇ]OS/i.test(line));
  if (emitterIndex >= 0) {
    for (const line of lines.slice(emitterIndex + 1, emitterIndex + 6)) {
      const name = cleanName(line);
      if (looksLikeName(name)) return name;
    }
  }
  // Empresa com sufixo societário em qualquer lugar.
  const company = lines.map(cleanName).find(line => looksLikeName(line) && /\b(LTDA|EIRELI|S\/A|S\.A\.?|ME|EPP|MEI)\b\.?$/i.test(line));
  return company;
};

export const parseFiscalDocumentText = (rawText: string): FiscalSuggestion => {
  const text = normalize(rawText);
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const result: FiscalSuggestion = { found: [] };

  const isInvoice = /DANFE|NF-?e\b|NFS-?e|Nota Fiscal|DOCUMENTO AUXILIAR DA NOTA/i.test(text);
  const isReceipt = /\bRECIBO\b/i.test(text);
  if (isInvoice) result.docType = 'nota_fiscal';
  else if (isReceipt) result.docType = 'recibo';

  const cnpj = CNPJ.exec(text);
  const cpf = CPF.exec(text);
  if (cnpj) result.providerDocument = cnpj[0];
  else if (cpf) result.providerDocument = cpf[0];
  if (result.providerDocument) result.found.push('CNPJ/CPF');

  const provider = providerName(text, lines);
  if (provider) { result.provider = provider; result.found.push('fornecedor'); }

  const date = dateAfter(text, [
    /DATA DA EMISS[AÃ]O/i, /Data e Hora da emiss[aã]o da NFS-?e/i, /Data e Hora (?:de|da) Emiss[aã]o/i,
    /Data de Emiss[aã]o/i, /Emitida em/i, /Compet[eê]ncia/i, /\bData\b/i,
  ]) || (() => {
    const first = DATE.exec(text);
    return first && validDate(first[1], first[2], first[3]) ? `${first[3]}-${first[2]}-${first[1]}` : undefined;
  })();
  if (date) { result.documentDate = date; result.found.push('data'); }

  const amount = amountAfter(text, [
    /VALOR TOTAL DA NOTA/i, /Valor L[ií]quido da NFS-?e/i, /Valor L[ií]quido/i, /VALOR TOTAL DO SERVI[CÇ]O/i,
    /Valor Total da NFS-?e/i, /Valor dos Servi[cç]os/i, /VALOR TOTAL/i, /Valor do Servi[cç]o/i,
    /a import[aâ]ncia de/i, /\bValor\b/i, /\bTOTAL\b/i,
  ]);
  if (amount) { result.amountCents = amount; result.found.push('valor'); }

  // Número da nota: "Número da NFS-e\n57", "Nº 000.012.345" (DANFE, com pontos).
  const number = /N[úu]mero da (?:NFS-?e|NF-?e|Nota)\s*[:\-]?\s*\n?\s*([\d.]{1,15})/i.exec(text)
    || /\bN[ºo°]\.?\s*[:\-]?\s*(\d{1,3}(?:\.\d{3})+|\d{1,10})\b/.exec(text);
  const invoiceNumber = number ? Number(number[1].replace(/\./g, '')) : 0;
  if (isInvoice) {
    const kind = /NFS-?e|SERVI[CÇ]O/i.test(text) ? 'NFS-e' : 'NF-e';
    result.description = invoiceNumber ? `${kind} nº ${invoiceNumber}` : kind;
  } else if (isReceipt) {
    const reference = /referente\s+(?:a|ao|à|aos|às)?\s*([^\n.]{3,120})/i.exec(text);
    result.description = reference ? `Recibo - ${reference[1].trim()}` : 'Recibo';
  }
  return result;
};
