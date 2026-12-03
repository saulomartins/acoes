import { describe, expect, it } from 'vitest';
import { parseFiscalDocumentText } from './fiscalDocumentParser';

// Textos no formato que o pdf-parse devolve (caixas quebradas em linhas).
const DANFE = `RECEBEMOS DE ELETRO FORTE MATERIAIS ELETRICOS LTDA OS PRODUTOS CONSTANTES DA NOTA FISCAL INDICADA AO LADO
NF-e
Nº 000.012.345
SÉRIE 1
IDENTIFICAÇÃO DO EMITENTE
ELETRO FORTE MATERIAIS ELETRICOS LTDA
RUA DAS FLORES, 100 - CENTRO
DANFE
DOCUMENTO AUXILIAR DA NOTA FISCAL ELETRÔNICA
CHAVE DE ACESSO
3526 1112 3456 7800 0190 5500 1000 0123 4510 0001 2345
CNPJ
12.345.678/0001-90
DESTINATÁRIO / REMETENTE
CONDOMINIO RESIDENCIAL TEMPLUM
98.765.432/0001-10
DATA DA EMISSÃO
05/11/2026
CÁLCULO DO IMPOSTO
VALOR TOTAL DOS PRODUTOS
1.180,00
VALOR TOTAL DA NOTA
1.234,56`;

const NFSE_NACIONAL = `DANFSe v1.0
Documento Auxiliar da NFS-e
Número da NFS-e
57
Data e Hora da emissão da NFS-e
12/11/2026 09:41:10
EMITENTE DA NFS-e
CNPJ / CPF / NIF
11.222.333/0001-44
Nome / Nome Empresarial
JARDINS VERDES PAISAGISMO ME
TOMADOR DO SERVIÇO
CNPJ / CPF / NIF
98.765.432/0001-10
Nome / Nome Empresarial
CONDOMINIO RESIDENCIAL TEMPLUM
Valor do Serviço R$ 850,00
Valor Líquido da NFS-e R$ 816,00`;

const RECIBO = `RECIBO
Recebi de Condomínio Residencial Templum a importância de R$ 350,00 (trezentos e cinquenta reais)
referente a conserto do portão da garagem.
São Paulo, 20/11/2026
João da Silva
CPF 123.456.789-09`;

describe('parseFiscalDocumentText', () => {
  it('DANFE de NF-e: emitente, CNPJ, data de emissão e valor total da nota', () => {
    const result = parseFiscalDocumentText(DANFE);
    expect(result).toMatchObject({
      docType: 'nota_fiscal',
      provider: 'ELETRO FORTE MATERIAIS ELETRICOS LTDA',
      providerDocument: '12.345.678/0001-90',
      documentDate: '2026-11-05',
      amountCents: 123456,
      description: 'NF-e nº 12345',
    });
  });

  it('NFS-e do padrão nacional: prestador (não o tomador) e valor líquido', () => {
    const result = parseFiscalDocumentText(NFSE_NACIONAL);
    expect(result).toMatchObject({
      docType: 'nota_fiscal',
      provider: 'JARDINS VERDES PAISAGISMO ME',
      providerDocument: '11.222.333/0001-44',
      documentDate: '2026-11-12',
      amountCents: 81600,
    });
    expect(result.description).toBe('NFS-e nº 57');
  });

  it('recibo digitado: CPF, valor, data e o "referente a"', () => {
    const result = parseFiscalDocumentText(RECIBO);
    expect(result).toMatchObject({
      docType: 'recibo',
      providerDocument: '123.456.789-09',
      amountCents: 35000,
      documentDate: '2026-11-20',
      description: 'Recibo - conserto do portão da garagem',
    });
  });

  it('texto sem nada reconhecível: nenhuma sugestão inventada', () => {
    const result = parseFiscalDocumentText('Foto digitalizada sem texto');
    expect(result.found).toEqual([]);
    expect(result.amountCents).toBeUndefined();
    expect(result.provider).toBeUndefined();
  });
});
