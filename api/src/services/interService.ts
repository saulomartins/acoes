import fs from 'fs';
import https from 'https';
import path from 'path';
import { URL } from 'url';
import { randomUUID } from 'crypto';
import { config } from '../config';

type BoletoInput = {
  payerName: string;
  payerDocument: string;
  amountCents: number;
  dueDate: string;
  description: string;
  payerEmail?: string | null;
  payerPhone?: string | null;
  payerStreet: string;
  payerNumber: string;
  payerComplement?: string | null;
  payerNeighborhood: string;
  payerCity: string;
  payerState: string;
  payerPostalCode: string;
  payerUnit?: string | null;
  // Sem multa/mora/desconto aqui, o Inter registra a cobrança isenta e o
  // boleto/Pix nunca refletem juros e multa por atraso, nem desconto
  // antecipado — o valor cobrado no banco fica sempre igual a amountCents,
  // não importa o quão atrasado. `fineValue`/`interestValue`/`discountValue`
  // usam a mesma convenção de billing_settings: número já em % para
  // PERCENT/PERCENT_MONTH, já em reais para FIXED (mesmas unidades de
  // services/lateFeeService.ts calculateLateFee). interestType 'FIXED' não
  // tem equivalente na API do Inter (mora lá é sempre uma taxa que acumula
  // por mês ou por dia, nunca um valor único) — fica isento nesse caso.
  fineType?: 'NONE' | 'PERCENT' | 'FIXED';
  fineValue?: number;
  interestType?: 'NONE' | 'PERCENT_MONTH' | 'FIXED';
  interestValue?: number;
  discountType?: 'NONE' | 'PERCENT' | 'FIXED';
  discountValue?: number;
  discountDays?: number;
};

export type InterIntegrationConfig = {
  id: string;
  clientId: string;
  clientSecret: string;
  certPath: string;
  keyPath: string;
  certPassphrase?: string | null;
  baseUrl: string;
  tokenPath: string;
  scopes: string;
  enabled: boolean;
};

type InterTokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
};

type CachedToken = {
  accessToken: string;
  expiresAt: number;
};

const tokenCache = new Map<string, CachedToken>();

const envIntegration = (): InterIntegrationConfig | null => {
  if (!config.inter.clientId || !config.inter.clientSecret || !config.inter.certPath || !config.inter.keyPath) {
    return null;
  }

  return {
    id: 'env',
    clientId: config.inter.clientId,
    clientSecret: config.inter.clientSecret,
    certPath: config.inter.certPath,
    keyPath: config.inter.keyPath,
    certPassphrase: config.inter.certPassphrase,
    baseUrl: config.inter.baseUrl,
    tokenPath: config.inter.tokenPath,
    scopes: config.inter.scopes,
    enabled: true,
  };
};

const isConfigured = (integration: InterIntegrationConfig | null | undefined) =>
  Boolean(
    integration?.enabled &&
      integration.clientId &&
      integration.clientSecret &&
      integration.certPath &&
      integration.keyPath &&
      integration.baseUrl &&
      integration.tokenPath,
  );

const resolveCertificatePath = (rawPath: string) => {
  const normalized = rawPath.trim().replace(/\\/g, '/');
  const projectRoot = path.resolve(__dirname, '../..');
  const candidates = [
    normalized,
    path.resolve(process.cwd(), normalized),
    path.resolve(projectRoot, normalized),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
};

const getHttpsAgent = (integration: InterIntegrationConfig) =>
  {
    const certPath = resolveCertificatePath(integration.certPath);
    const keyPath = resolveCertificatePath(integration.keyPath);

    if (!certPath) {
      throw new Error(`Certificado do Banco Inter não encontrado em ${integration.certPath}.`);
    }

    if (!keyPath) {
      throw new Error(`Chave do Banco Inter não encontrada em ${integration.keyPath}.`);
    }

    return new https.Agent({
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath),
      passphrase: integration.certPassphrase || undefined,
    });
  };

const interRequest = <T>(
  integration: InterIntegrationConfig,
  path: string,
  options: {
    method: 'GET' | 'POST' | 'PUT';
    headers?: Record<string, string>;
    body?: string;
  },
) =>
  new Promise<T>((resolve, reject) => {
    const url = new URL(path, integration.baseUrl);
    const body = options.body || '';

    const request = https.request(
      url,
      {
        method: options.method,
        agent: getHttpsAgent(integration),
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
          ...(options.headers || {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];

        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          const responseText = Buffer.concat(chunks).toString('utf8');
          let data: unknown = null;
          if (responseText) {
            try {
              data = JSON.parse(responseText);
            } catch {
              // O Inter às vezes responde com corpo não-JSON (HTML de gateway,
              // texto puro) em erros inesperados (ex.: rota/permissão indisponível).
              // Sem o try/catch, esse JSON.parse jogava uma exceção dentro do
              // callback de socket — fora da cadeia da Promise — o que derrubava
              // o processo Node inteiro em vez de só rejeitar esta chamada.
              const parseError = new Error(responseText.slice(0, 200) || 'O Banco Inter retornou uma resposta inesperada.');
              (parseError as any).statusCode = response.statusCode;
              (parseError as any).provider = 'inter';
              return reject(parseError);
            }
          }

          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            const violations = Array.isArray((data as any)?.violacoes)
              ? (data as any).violacoes.map((item: any) => item?.razao).filter(Boolean).join(' ')
              : '';
            const detail = violations || (data as any)?.detail || response.statusMessage || 'O Banco Inter rejeitou a solicitação.';
            const apiError = new Error(detail);
            (apiError as any).statusCode = response.statusCode;
            (apiError as any).provider = 'inter';
            return reject(apiError);
          }

          return resolve(data as T);
        });
      },
    );

    request.on('error', (error: any) => {
      const nestedMessage = Array.isArray(error?.errors) ? error.errors.find((item: any) => item?.message)?.message : null;
      const message = error?.message || nestedMessage || (error?.code === 'EACCES'
        ? 'O servidor não possui permissão para acessar o Banco Inter por HTTPS.'
        : 'Falha de conexão com o Banco Inter.');
      const connectionError = new Error(message);
      (connectionError as any).code = error?.code;
      reject(connectionError);
    });

    request.setTimeout(15_000, () => {
      request.destroy(new Error('Tempo limite excedido ao conectar com o Banco Inter.'));
    });

    if (body) {
      request.write(body);
    }

    request.end();
  });

export const getInterAccessToken = async (integrationInput?: InterIntegrationConfig | null) => {
  const integration = integrationInput || envIntegration();

  if (!isConfigured(integration)) {
    return null;
  }

  const activeIntegration = integration as InterIntegrationConfig;
  const cacheKey = activeIntegration.id;
  const cachedToken = tokenCache.get(cacheKey);

  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.accessToken;
  }

  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: activeIntegration.clientId,
    client_secret: activeIntegration.clientSecret,
    scope: activeIntegration.scopes,
  });

  const token = await interRequest<InterTokenResponse>(activeIntegration, activeIntegration.tokenPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  const nextToken = {
    accessToken: token.access_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  };

  tokenCache.set(cacheKey, nextToken);

  return nextToken.accessToken;
};

export const createInterBoleto = async (input: BoletoInput, integration?: InterIntegrationConfig | null) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
    throw new Error('A data de vencimento deve estar no formato AAAA-MM-DD para envio ao Banco Inter.');
  }
  const accessToken = await getInterAccessToken(integration);

  if (!accessToken) {
    return {
      provider: 'inter',
      status: 'pending_configuration',
      externalId: null,
      digitableLine: null,
      pdfUrl: null,
      payload: input,
    };
  }

  const phone = (input.payerPhone || '').replace(/\D/g, '');
  const seuNumero = randomUUID().replace(/-/g, '').slice(0, 15);
  // codigo/taxa/valor conferidos contra a documentação pública da API
  // Cobrança v3 do Inter (exemplo de payload/resposta real). Omitir o campo
  // inteiro (em vez de mandar algo tipo "ISENTO") é a forma documentada de
  // dizer "sem multa/mora/desconto" — mesmo comportamento de hoje quando
  // fineType/interestType/discountType é 'NONE'.
  const multa = input.fineType === 'PERCENT' ? { codigo: 'PERCENTUAL', taxa: input.fineValue }
    : input.fineType === 'FIXED' ? { codigo: 'VALORFIXO', valor: input.fineValue }
    : null;
  const mora = input.interestType === 'PERCENT_MONTH' ? { codigo: 'TAXAMENSAL', taxa: input.interestValue }
    : null;
  const descontos = input.discountType === 'PERCENT' ? [{ codigo: 'PERCENTUALDATAINFORMADA', quantidadeDias: input.discountDays ?? 0, taxa: input.discountValue }]
    : input.discountType === 'FIXED' ? [{ codigo: 'VALORFIXODATAINFORMADA', quantidadeDias: input.discountDays ?? 0, valor: input.discountValue }]
    : null;
  const response = await interRequest<{ codigoSolicitacao: string }>(integration as InterIntegrationConfig, '/cobranca/v3/cobrancas', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      seuNumero,
      valorNominal: Number((input.amountCents / 100).toFixed(2)),
      dataVencimento: input.dueDate,
      numDiasAgenda: 30,
      pagador: {
        ...(input.payerEmail ? { email: input.payerEmail } : {}),
        ...(phone.length >= 10 ? { ddd: phone.slice(0, 2), telefone: phone.slice(2) } : {}),
        numero: input.payerNumber,
        complemento: input.payerComplement || input.payerUnit || undefined,
        cpfCnpj: input.payerDocument.replace(/\D/g, ''),
        tipoPessoa: input.payerDocument.replace(/\D/g, '').length === 11 ? 'FISICA' : 'JURIDICA',
        nome: input.payerName,
        endereco: input.payerStreet,
        bairro: input.payerNeighborhood,
        cidade: input.payerCity,
        uf: input.payerState.toUpperCase(),
        cep: input.payerPostalCode.replace(/\D/g, ''),
      },
      mensagem: { linha1: input.description.slice(0, 78) },
      formasRecebimento: ['BOLETO', 'PIX'],
      ...(multa ? { multa } : {}),
      ...(mora ? { mora } : {}),
      ...(descontos ? { descontos } : {}),
    }),
  });

  return {
    provider: 'inter',
    status: 'processing',
    externalId: response.codigoSolicitacao,
    digitableLine: null,
    pdfUrl: `/cobranca/v3/cobrancas/${response.codigoSolicitacao}/pdf`,
    payload: input,
    seuNumero,
  };
};

export const getInterBoleto = async (codigoSolicitacao: string, integration: InterIntegrationConfig) => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Inter integration is disabled or incomplete');
  return interRequest<{
    cobranca: { situacao: string; dataSituacao?: string; dataVencimento?: string; valorNominal?: number };
    boleto?: { linhaDigitavel?: string; codigoBarras?: string };
    pix?: { pixCopiaECola?: string };
  }>(integration, `/cobranca/v3/cobrancas/${codigoSolicitacao}`, {
    method: 'GET', headers: { Authorization: `Bearer ${accessToken}` },
  });
};

// Resumo do que o Inter devolveu (consulta ou webhook), para invoice_events.
// Antes ia a resposta inteira (~1,2 kB por evento, com dados do pagador e o
// Pix copia-e-cola): a tabela sozinha era mais da metade do banco. Fica só o
// que serve para entender a linha do tempo do boleto.
export const summarizeInterEvent = (payload: any) => {
  const cobranca = payload?.cobranca ?? payload ?? {};
  const summary: Record<string, unknown> = {
    situacao: cobranca.situacao ?? payload?.situacao ?? null,
    dataSituacao: cobranca.dataSituacao ?? payload?.dataHoraSituacao ?? payload?.dataSituacao ?? null,
    dataVencimento: cobranca.dataVencimento ?? payload?.dataVencimento ?? null,
    valorNominal: cobranca.valorNominal ?? payload?.valorNominal ?? null,
    valorTotalRecebido: cobranca.valorTotalRecebido ?? payload?.valorTotalRecebido ?? null,
    origemRecebimento: cobranca.origemRecebimento ?? payload?.origemRecebimento ?? null,
    // Identificadores: provam de onde veio a baixa na conciliação com o extrato.
    codigoSolicitacao: cobranca.codigoSolicitacao ?? payload?.codigoSolicitacao ?? null,
    seuNumero: cobranca.seuNumero ?? payload?.seuNumero ?? null,
    nossoNumero: payload?.boleto?.nossoNumero ?? cobranca.nossoNumero ?? payload?.nossoNumero ?? null,
  };
  // 'resumido' marca o evento para a limpeza diária não reprocessá-lo.
  return { ...Object.fromEntries(Object.entries(summary).filter(([, value]) => value !== null && value !== undefined && value !== '')), resumido: true };
};

// Cancela (baixa) uma cobrança no Inter — API Cobrança v3, POST
// /cobrancas/{codigoSolicitacao}/cancelar, resposta 202 sem corpo. Usado pela
// taxa de reserva de espaço: reserva cancelada não pode deixar um boleto
// pagável para trás. O status local vira 'canceled' por quem chamou (ou pelo
// webhook/sincronização logo depois).
export const cancelInterBoleto = async (codigoSolicitacao: string, reason: string, integration: InterIntegrationConfig) => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  await interRequest(integration, `/cobranca/v3/cobrancas/${codigoSolicitacao}/cancelar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ motivoCancelamento: reason.slice(0, 50) }),
  });
};

// Webhook da API Cobrança v3: um endereço por conta/aplicação do Inter, para
// onde o banco manda cada mudança de situação (pago, atrasado, cancelado...).
// Sem ele, o "pago" só chega aqui quando alguém consulta o banco — e um
// morador que pagou pode receber aviso de vencido (caso de 11/12/2026).
// O sistema nunca cadastrava esse endereço: era um passo manual esquecido.
const INTER_WEBHOOK_PATH = '/cobranca/v3/cobrancas/webhook';

export const getInterWebhook = async (integration: InterIntegrationConfig): Promise<{ webhookUrl: string; criacao?: string; atualizacao?: string } | null> => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  try {
    return await interRequest(integration, INTER_WEBHOOK_PATH, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } });
  } catch (error: any) {
    if (error?.statusCode === 404) return null; // nenhum webhook cadastrado
    throw error;
  }
};

export const registerInterWebhook = async (integration: InterIntegrationConfig, webhookUrl: string) => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  await interRequest(integration, INTER_WEBHOOK_PATH, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ webhookUrl }),
  });
};

// Situações que a API do Inter pode reportar para uma cobrança, e o status
// local (invoice_status, só 5 valores) que cada uma representa. Único lugar
// desse mapeamento — usado tanto pela sincronização individual quanto pela
// busca/reconciliação em lote, pra evitar as duas implementações divergirem
// de novo (era a causa de MARCADO_RECEBIDO, EM_PROCESSAMENTO, FALHA_EMISSAO
// e PROTESTO ficarem invisíveis pro sistema).
export type LocalInvoiceStatus = 'pending_provider' | 'issued' | 'paid' | 'overdue' | 'canceled';
const INTER_STATUS_MAP: Record<string, LocalInvoiceStatus> = {
  A_RECEBER: 'issued',
  ATRASADO: 'overdue',
  EXPIRADO: 'overdue',
  PROTESTO: 'overdue', // dívida enviada a cartório: continua contando como em aberto/atrasada
  RECEBIDO: 'paid',
  MARCADO_RECEBIDO: 'paid', // conciliado manualmente no banco (fora do fluxo padrão) — mesmo efeito de pago
  CANCELADO: 'canceled',
  ARQUIVADO: 'canceled',
  FALHA_EMISSAO: 'canceled', // tentativa não gerou boleto utilizável; libera o morador para nova emissão
  // EM_PROCESSAMENTO e qualquer situação não mapeada caem no fallback abaixo.
};
export const mapInterStatus = (situacao: string | null | undefined): LocalInvoiceStatus =>
  INTER_STATUS_MAP[situacao || ''] || 'pending_provider';

export type InterListedBoleto = {
  cobranca: {
    codigoSolicitacao: string;
    situacao: string;
    dataVencimento: string;
    dataSituacao?: string;
    valorNominal: number | string;
    valorTotalRecebido?: number | string;
    pagador?: { nome?: string; cpfCnpj?: string };
  };
  boleto?: { linhaDigitavel?: string; codigoBarras?: string };
  pix?: { pixCopiaECola?: string };
};

// Consulta uma única janela de datas, paginando até o fim. A API do Inter
// costuma limitar o intervalo aceito entre dataInicial/dataFinal (não é
// documentado com precisão, mas relatos de integração apontam algo em torno
// de 90 dias a 1 ano); por isso quem chama esta função deve fatiar períodos
// longos em janelas menores via listInterBoletosByPayer.
const listInterBoletosWindow = async (
  document: string | null,
  startDate: string,
  endDate: string,
  integration: InterIntegrationConfig,
) => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  const charges: InterListedBoleto[] = [];
  let page = 0;
  let lastPage = false;
  while (!lastPage) {
    // filtrarDataPor:'EMISSAO' — o período configurado em "Vincular banco ao
    // condomínio" (boleto_sync_start_period) filtra por quando o boleto foi
    // EMITIDO, não por quando vence (um boleto de dezembro pode vencer em
    // janeiro; filtrar por vencimento traria boletos emitidos antes do corte).
    const params = new URLSearchParams({
      dataInicial: startDate, dataFinal: endDate, filtrarDataPor: 'EMISSAO',
      'paginacao.itensPorPagina': '1000',
      'paginacao.paginaAtual': String(page), ordenarPor: 'DATA_EMISSAO', tipoOrdenacao: 'DESC',
    });
    if (document) params.set('cpfCnpjPessoaPagadora', document);
    const response = await interRequest<{ totalPaginas?: number; ultimaPagina?: boolean; cobrancas?: InterListedBoleto[] }>(
      integration, `/cobranca/v3/cobrancas?${params.toString()}`,
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    charges.push(...(response.cobrancas || []));
    lastPage = response.ultimaPagina === true || page + 1 >= Number(response.totalPaginas || 1);
    page += 1;
  }
  return charges;
};

// Fatia [startDate, endDate] em janelas de até ~330 dias, pois a API do Inter
// pode ignorar ou rejeitar intervalos muito longos numa única chamada. Passar
// payerDocument=null busca todas as cobranças da conta, sem filtrar por
// pagador (usado para varrer o condomínio inteiro).
export const listInterBoletosByPayer = async (
  payerDocument: string | null,
  startDate: string,
  endDate: string,
  integration: InterIntegrationConfig,
) => {
  const document = payerDocument ? payerDocument.replace(/\D/g, '') : '';
  if (document && ![11, 14].includes(document.length)) throw new Error('CPF/CNPJ do pagador inválido para consulta no Banco Inter.');
  const windowDays = 330;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const charges: InterListedBoleto[] = [];
  for (let windowStart = start; windowStart <= end; windowStart = new Date(windowStart.getTime() + windowDays * dayMs)) {
    const windowEndCandidate = new Date(windowStart.getTime() + (windowDays - 1) * dayMs);
    const windowEnd = windowEndCandidate < end ? windowEndCandidate : end;
    const iso = (date: Date) => date.toISOString().slice(0, 10);
    charges.push(...await listInterBoletosWindow(document || null, iso(windowStart), iso(windowEnd), integration));
  }
  return charges;
};

export type InterExtratoTransacao = {
  dataEntrada: string;
  tipoOperacao: 'C' | 'D';
  tipoTransacao?: string;
  valor: number | string;
  titulo?: string;
  descricao?: string;
};

const listInterExtratoWindow = async (
  startDate: string,
  endDate: string,
  integration: InterIntegrationConfig,
) => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  // dataInicio/dataFim usam YYYY-MM-DD, igual ao resto da API do Inter — a
  // doc de banking (developers.inter.co/references/banking) confirma esse
  // formato para GET /banking/v2/extrato, não DD-MM-YYYY.
  const params = new URLSearchParams({
    dataInicio: startDate,
    dataFim: endDate,
  });
  const response = await interRequest<{ transacoes?: InterExtratoTransacao[] }>(
    integration, `/banking/v2/extrato?${params.toString()}`,
    { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
  );
  return response.transacoes || [];
};

// Fatia [startDate, endDate] em janelas de até 90 dias, pois a API de
// extrato do Inter limita o período aceito por chamada (diferente da API de
// cobrança, que aceita janelas maiores). Esse endpoint não pagina.
export const listInterExtrato = async (
  startDate: string,
  endDate: string,
  integration: InterIntegrationConfig,
) => {
  const windowDays = 90;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const transactions: InterExtratoTransacao[] = [];
  for (let windowStart = start; windowStart <= end; windowStart = new Date(windowStart.getTime() + windowDays * dayMs)) {
    const windowEndCandidate = new Date(windowStart.getTime() + (windowDays - 1) * dayMs);
    const windowEnd = windowEndCandidate < end ? windowEndCandidate : end;
    const iso = (date: Date) => date.toISOString().slice(0, 10);
    transactions.push(...await listInterExtratoWindow(iso(windowStart), iso(windowEnd), integration));
  }
  return transactions;
};

// Compartilhado entre PDF de boleto e PDF de extrato — o Inter às vezes
// devolve o PDF puro e às vezes um JSON com o conteúdo em base64
// (chave "pdf", "arquivo" ou "data" dependendo do endpoint), então essa
// função cobre os dois formatos de resposta possíveis.
const fetchInterPdf = async (path: string, integration: InterIntegrationConfig, notFoundMessage: string): Promise<Buffer> => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  return new Promise<Buffer>((resolve, reject) => {
    const request=https.request(new URL(path,integration.baseUrl),{
      method:'GET',agent:getHttpsAgent(integration),headers:{Accept:'application/pdf, application/json',Authorization:`Bearer ${accessToken}`},
    },response=>{const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(Buffer.from(chunk)));response.on('end',()=>{const buffer=Buffer.concat(chunks);const text=buffer.toString('utf8');if(!response.statusCode||response.statusCode<200||response.statusCode>=300){let message=text;try{const parsed=JSON.parse(text);message=parsed?.violacoes?.map((item:any)=>item.razao).join(' ')||parsed?.detail||text}catch{}return reject(new Error(message||notFoundMessage))}
      if(buffer.subarray(0,4).toString()==='%PDF')return resolve(buffer);
      try{const parsed=JSON.parse(text);const encoded=typeof parsed==='string'?parsed:parsed?.pdf||parsed?.arquivo||parsed?.data;if(typeof encoded!=='string')throw new Error('Resposta do Banco Inter sem o conteúdo do PDF.');const pdf=Buffer.from(encoded.replace(/^data:application\/pdf;base64,/,''),'base64');if(pdf.subarray(0,4).toString()!=='%PDF')throw new Error('O arquivo devolvido pelo Banco Inter não é um PDF válido.');resolve(pdf)}catch{reject(new Error('O Banco Inter retornou uma resposta inválida para o PDF.'))}})});
    request.on('error',(error:any)=>reject(new Error(error?.message||error?.errors?.[0]?.message||'Falha ao baixar o PDF no Banco Inter.')));request.end();
  });
};

export const getInterBoletoPdf = (codigoSolicitacao: string, integration: InterIntegrationConfig) =>
  fetchInterPdf(`/cobranca/v3/cobrancas/${codigoSolicitacao}/pdf`, integration, 'O Banco Inter não disponibilizou o PDF deste boleto.');

// GET /banking/v2/extrato/exportar — mesmas janelas de 90 dias do extrato
// normal (dataInicio/dataFim em YYYY-MM-DD), requer o mesmo escopo
// extrato.read.
export const getInterExtratoPdf = (startDate: string, endDate: string, integration: InterIntegrationConfig) => {
  const params = new URLSearchParams({ dataInicio: startDate, dataFim: endDate });
  return fetchInterPdf(`/banking/v2/extrato/exportar?${params.toString()}`, integration, 'O Banco Inter não disponibilizou o PDF do extrato.');
};

export type InterSaldo = {
  disponivel: number;
  bloqueadoCheque?: number;
  bloqueadoJudicialmente?: number;
  bloqueadoAdministrativo?: number;
  limite?: number;
  dataReferencia?: string;
};

// GET /banking/v2/saldo — sem dataSaldo retorna o saldo/bloqueios até agora;
// com dataSaldo retorna só "disponivel" naquele dia específico.
export const getInterSaldo = async (date: string, integration: InterIntegrationConfig): Promise<InterSaldo> => {
  const accessToken = await getInterAccessToken(integration);
  if (!accessToken) throw new Error('Integração Banco Inter desabilitada ou incompleta.');
  const params = new URLSearchParams({ dataSaldo: date });
  return interRequest<InterSaldo>(integration, `/banking/v2/saldo?${params.toString()}`, {
    method: 'GET', headers: { Authorization: `Bearer ${accessToken}` },
  });
};
